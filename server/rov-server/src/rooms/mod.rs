//! Live Draft Room subsystem: in-memory hub, HTTP routes, and WebSocket protocol.

pub mod ai;
pub mod hub;
pub mod routes;
pub mod ws;

pub use hub::{
    ActiveRoom, FREE_MAX_ROOMS, FREE_ROOM_TTL_SECS, MAX_ACTIVE_ROOMS, MAX_CONNS_PER_ROOM, MAX_WS_FRAME_BYTES,
    MAX_WS_PER_IP, PAID_MAX_ROOMS, PAID_ROOM_TTL_SECS, ParticipantInfo, RoomHub, RoomLoadError, current_time_ms,
    current_time_secs,
};
