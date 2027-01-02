//! `UserDatabase`: connection reuse, Python-style transactions, the injected clock and token source.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::{Connection, Transaction, TransactionBehavior};

use crate::clock::{Clock, SystemClock, SystemTokens, TokenSource};
use crate::{DbError, DbResult, MAX_USERS_DEFAULT};

/// How a unit of work opens its transaction.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Begin {
    /// Python's implicit transaction: started on the first write, so reads do not lock the file.
    Deferred,
    /// `BEGIN IMMEDIATE`: take the write lock before reading, for read-modify-write sequences.
    Immediate,
    /// No transaction at the start; `f` may run `BEGIN IMMEDIATE` itself after some reads. An open transaction is
    /// committed at the end (Python `with conn:` around reads that may later take the write lock).
    Lazy,
}

pub type GameNormalizer = Arc<dyn Fn(&serde_json::Value) -> Result<serde_json::Value, String> + Send + Sync>;

/// Thread-safe SQLite storage isolating draft and combat data per user.
pub struct UserDatabase {
    pub db_path: PathBuf,
    pub max_users: i64,
    /// Serializes writers inside this process (Python `self._lock`).
    pub(crate) lock: Mutex<()>,
    /// Idle connections; a unit of work takes one and returns it, so the schema is not re-parsed per call.
    pool: Mutex<Vec<Connection>>,
    initialized: Mutex<bool>,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) tokens: Arc<dyn TokenSource>,
    /// `RecordedDraftGameSchema.model_validate(game).model_dump()`: the server installs the schema; the default keeps
    /// the game as stored.
    pub game_normalizer: Option<GameNormalizer>,
    /// Usernames that always have paid access (configured admins), stored lowercase.
    pub(crate) paid_usernames: HashSet<String>,
    /// Optional active campaign gift automatically issued to newly registered accounts until `claim_until`.
    pub(crate) signup_gift_campaign: Option<crate::gifts::SignupGiftCampaign>,
    pub(crate) page_visits_pruned_on: Mutex<Option<String>>,
    /// Day number (ms / 86 400 000) of the last history-log prune.
    pub(crate) history_pruned_day: Mutex<Option<i64>>,
}

impl UserDatabase {
    pub fn new(db_path: impl AsRef<Path>) -> Self {
        Self::with_sources(db_path, MAX_USERS_DEFAULT, Arc::new(SystemClock), Arc::new(SystemTokens))
    }

    pub fn with_sources(
        db_path: impl AsRef<Path>,
        max_users: i64,
        clock: Arc<dyn Clock>,
        tokens: Arc<dyn TokenSource>,
    ) -> Self {
        let db_path = db_path.as_ref().to_path_buf();
        if let Some(parent) = db_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        Self {
            db_path,
            max_users,
            lock: Mutex::new(()),
            pool: Mutex::new(Vec::new()),
            initialized: Mutex::new(false),
            clock,
            tokens,
            game_normalizer: None,
            paid_usernames: HashSet::new(),
            signup_gift_campaign: None,
            page_visits_pruned_on: Mutex::new(None),
            history_pruned_day: Mutex::new(None),
        }
    }

    /// Grant paid access to the given usernames regardless of pass state (stored lowercase).
    pub fn set_paid_usernames(&mut self, usernames: &[String]) {
        self.paid_usernames = usernames.iter().map(|u| u.to_lowercase()).collect();
    }

    /// Configure an optional time-boxed gift issued to newly created accounts until its claim deadline.
    pub fn set_signup_gift_campaign(&mut self, campaign: Option<crate::gifts::SignupGiftCampaign>) {
        self.signup_gift_campaign = campaign;
    }

    /// `int(time.time())`.
    pub fn now(&self) -> i64 {
        self.clock.time() as i64
    }

    /// `secrets.token_urlsafe(n)` from the database's token source.
    pub fn token_urlsafe(&self, n: usize) -> String {
        self.tokens.token_urlsafe(n)
    }

    /// `time.time()` with its fraction.
    pub fn now_f64(&self) -> f64 {
        self.clock.time()
    }

    /// `int(time.time() * 1000)`.
    #[allow(dead_code)] // used by mixins not yet ported
    pub fn now_ms(&self) -> i64 {
        (self.clock.time() * 1000.0) as i64
    }

    pub(crate) fn write_lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn open_connection(&self) -> DbResult<Connection> {
        let conn = Connection::open(&self.db_path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; \
             PRAGMA temp_store=MEMORY; PRAGMA cache_size=-4000;",
        )?;
        Ok(conn)
    }

    fn take_connection(&self) -> DbResult<Connection> {
        match self.pool.lock().unwrap_or_else(|p| p.into_inner()).pop() {
            Some(c) => Ok(c),
            None => self.open_connection(),
        }
    }

    fn return_connection(&self, conn: Connection) {
        if conn.is_autocommit() {
            let mut pool = self.pool.lock().unwrap_or_else(|p| p.into_inner());
            if pool.len() < 4 {
                pool.push(conn);
            }
        }
    }

    /// Run read-only queries on a pooled connection without opening a write transaction.
    pub(crate) fn read<T>(&self, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        let conn = self.take_connection()?;
        let result = f(&conn);
        self.return_connection(conn);
        result
    }

    /// Run a read-modify-write sequence inside an RAII `BEGIN IMMEDIATE` transaction.
    #[allow(dead_code)]
    pub(crate) fn write<T>(&self, f: impl FnOnce(&mut Transaction<'_>) -> DbResult<T>) -> DbResult<T> {
        let mut conn = self.take_connection()?;
        let result = (|| {
            let mut tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let value = f(&mut tx)?;
            tx.commit()?;
            Ok(value)
        })();
        self.return_connection(conn);
        result
    }

    /// Run `f` inside one transaction: commit when it returns Ok, roll back on Err (RAII).
    pub(crate) fn tx<T>(&self, begin: Begin, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        self.tx_once(begin, f)
    }

    /// [`Self::tx`] with `Begin::Deferred`. A deferred transaction that read first cannot wait for the write
    /// lock: SQLite skips the busy timeout once a read is open, and answers `SQLITE_BUSY` at once while another
    /// connection writes, or `SQLITE_BUSY_SNAPSHOT` once it has committed. Python never hit this, because its
    /// reads ran outside the transaction. The work was rolled back, so it runs once more under `BEGIN IMMEDIATE`,
    /// which does wait.
    pub(crate) fn deferred_tx<T>(&self, f: impl Fn(&Connection) -> DbResult<T>) -> DbResult<T> {
        match self.tx_once(Begin::Deferred, &f) {
            Err(DbError::Sqlite(e)) if is_busy(&e) => self.tx_once(Begin::Immediate, &f),
            other => other,
        }
    }

    fn tx_once<T>(&self, begin: Begin, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        let mut conn = self.take_connection()?;
        let result = match begin {
            Begin::Immediate => (|| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let value = f(&tx)?;
                tx.commit()?;
                Ok(value)
            })(),
            Begin::Deferred => (|| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Deferred)?;
                let value = f(&tx)?;
                tx.commit()?;
                Ok(value)
            })(),
            Begin::Lazy => {
                let res = f(&conn);
                if !conn.is_autocommit() {
                    match &res {
                        Ok(_) => {
                            if let Err(e) = conn.execute_batch("COMMIT") {
                                self.return_connection(conn);
                                return Err(e.into());
                            }
                        }
                        Err(_) => {
                            let _ = conn.execute_batch("ROLLBACK");
                        }
                    }
                }
                res
            }
        };
        self.return_connection(conn);
        result
    }

    /// Create or migrate the schema once per database file.
    pub fn ensure_schema(&self) -> DbResult<()> {
        let mut done = self.initialized.lock().unwrap_or_else(|p| p.into_inner());
        if *done && self.db_path.exists() {
            return Ok(());
        }
        if let Some(parent) = self.db_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        // A recreated file must not be written through connections to the old one.
        self.pool.lock().unwrap_or_else(|p| p.into_inner()).clear();
        let mut conn = self.open_connection()?;
        crate::schema::create_and_migrate(&mut conn)?;
        self.pool.lock().unwrap_or_else(|p| p.into_inner()).push(conn);
        *done = true;
        Ok(())
    }

    pub(crate) fn normalize_game(&self, game: &serde_json::Value) -> crate::DbResult<serde_json::Value> {
        match &self.game_normalizer {
            Some(f) => f(game).map_err(crate::DbError::Validation),
            None => Ok(game.clone()),
        }
    }

    /// Close idle connections, e.g. before deleting a temporary database file.
    pub fn close(&self) {
        self.pool.lock().unwrap_or_else(|p| p.into_inner()).clear();
    }
}

/// `SQLITE_BUSY` and its extended codes (`SQLITE_BUSY_SNAPSHOT` among them).
fn is_busy(e: &rusqlite::Error) -> bool {
    matches!(e, rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::DatabaseBusy)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// Another connection commits between this transaction's read and its write: the first try ends in
    /// `SQLITE_BUSY_SNAPSHOT` and the second, under `BEGIN IMMEDIATE`, succeeds.
    #[test]
    fn a_deferred_read_then_write_survives_a_concurrent_commit() {
        let dir = std::env::temp_dir().join(format!("rov_db_snapshot_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = UserDatabase::new(dir.join("app.db"));
        db.ensure_schema().unwrap();
        db.tx(Begin::Immediate, |c| Ok(c.execute_batch("CREATE TABLE snap (x INTEGER)")?)).unwrap();
        let other = Connection::open(dir.join("app.db")).unwrap();
        let tries = Cell::new(0);
        let result = db.deferred_tx(|c| {
            tries.set(tries.get() + 1);
            let n: i64 = c.query_row("SELECT COUNT(*) FROM snap", [], |r| r.get(0))?;
            if tries.get() == 1 {
                other.execute("INSERT INTO snap VALUES (100)", []).unwrap();
            }
            c.execute("INSERT INTO snap VALUES (?)", [n])?;
            Ok(n)
        });
        assert_eq!(tries.get(), 2);
        assert_eq!(result.unwrap(), 1);
        drop(other);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Another connection is writing when this transaction, having read, wants to write: the first try ends
    /// in `SQLITE_BUSY` at once, and the second, under `BEGIN IMMEDIATE`, waits for the writer and succeeds.
    /// Concurrent sign-ups failed with "database is locked" before.
    #[test]
    fn a_deferred_read_then_write_waits_for_a_concurrent_writer() {
        let dir = std::env::temp_dir().join(format!("rov_db_busy_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = UserDatabase::new(dir.join("app.db"));
        db.ensure_schema().unwrap();
        db.tx(Begin::Immediate, |c| Ok(c.execute_batch("CREATE TABLE busy (x INTEGER)")?)).unwrap();
        let other = Connection::open(dir.join("app.db")).unwrap();
        let (started, release) = (std::sync::mpsc::channel(), std::sync::mpsc::channel::<()>());
        let tries = Cell::new(0);
        let writer = std::thread::scope(|s| {
            let handle = s.spawn(move || {
                let (started_tx, release_rx) = (started.0, release.1);
                release_rx.recv().unwrap();
                other.execute_batch("BEGIN IMMEDIATE; INSERT INTO busy VALUES (100);").unwrap();
                started_tx.send(()).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(300));
                other.execute_batch("COMMIT").unwrap();
            });
            let result = db.deferred_tx(|c| {
                tries.set(tries.get() + 1);
                let n: i64 = c.query_row("SELECT COUNT(*) FROM busy", [], |r| r.get(0))?;
                if tries.get() == 1 {
                    release.0.send(()).unwrap();
                    started.1.recv().unwrap();
                }
                c.execute("INSERT INTO busy VALUES (?)", [n])?;
                Ok(n)
            });
            handle.join().unwrap();
            result
        });
        assert_eq!(tries.get(), 2);
        assert_eq!(writer.unwrap(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
