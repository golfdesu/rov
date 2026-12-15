//! `UserDatabase`: connection reuse, Python-style transactions, the injected clock and token source.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicI64;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;

use crate::clock::{Clock, SystemClock, SystemTokens, TokenSource};
use crate::{DbResult, MAX_USERS_DEFAULT};

/// How a unit of work opens its transaction.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Begin {
    /// Python's implicit transaction: started on the first write, so reads do not lock the file.
    Deferred,
    /// `BEGIN IMMEDIATE`: take the write lock before reading, for read-modify-write sequences.
    Immediate,
}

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
    #[allow(dead_code)] // read by mixins not yet ported
    pub(crate) coach_cache_cleanup_after: AtomicI64,
    #[allow(dead_code)] // read by mixins not yet ported
    pub(crate) page_visits_pruned_on: Mutex<Option<String>>,
    /// Day number (ms / 86 400 000) of the last history-log prune.
    #[allow(dead_code)] // read by mixins not yet ported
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
            coach_cache_cleanup_after: AtomicI64::new(0),
            page_visits_pruned_on: Mutex::new(None),
            history_pruned_day: Mutex::new(None),
        }
    }

    /// `int(time.time())`.
    pub(crate) fn now(&self) -> i64 {
        self.clock.time() as i64
    }

    /// `int(time.time() * 1000)`.
    #[allow(dead_code)] // used by mixins not yet ported
    pub(crate) fn now_ms(&self) -> i64 {
        (self.clock.time() * 1000.0) as i64
    }

    pub(crate) fn write_lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn open_connection(&self) -> DbResult<Connection> {
        let conn = Connection::open(&self.db_path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL; \
             PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000;",
        )?;
        Ok(conn)
    }

    /// Run `f` inside one transaction: commit when it returns Ok, roll back on Err (Python `with conn:`).
    pub(crate) fn tx<T>(&self, begin: Begin, f: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        let conn = match self.pool.lock().unwrap_or_else(|p| p.into_inner()).pop() {
            Some(c) => c,
            None => self.open_connection()?,
        };
        let result = (|| {
            conn.execute_batch(if begin == Begin::Immediate { "BEGIN IMMEDIATE" } else { "BEGIN" })?;
            match f(&conn) {
                Ok(v) => {
                    conn.execute_batch("COMMIT")?;
                    Ok(v)
                }
                Err(e) => {
                    let _ = conn.execute_batch("ROLLBACK");
                    Err(e)
                }
            }
        })();
        if conn.is_autocommit() {
            self.pool.lock().unwrap_or_else(|p| p.into_inner()).push(conn);
        }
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
        let conn = self.open_connection()?;
        crate::schema::create_and_migrate(&conn)?;
        self.pool.lock().unwrap_or_else(|p| p.into_inner()).push(conn);
        *done = true;
        Ok(())
    }

    /// Close idle connections, e.g. before deleting a temporary database file.
    pub fn close(&self) {
        self.pool.lock().unwrap_or_else(|p| p.into_inner()).clear();
    }
}
