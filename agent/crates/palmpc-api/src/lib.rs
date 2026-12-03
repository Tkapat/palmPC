//! HTTP/API layer for palmPC. Networking lives here; filesystem work stays in
//! `palmpc-core`.

pub mod audit;
pub mod config;
pub mod discovery;
pub mod identity;
pub mod inhibitor;
pub mod pairing;
pub mod registry;
pub mod routes;
pub mod server;
pub mod tls;
