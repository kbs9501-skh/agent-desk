//! Pure Agent Desk logic that does not touch the network or the OS credential store.
//! The API key never appears in these types' serialized settings.

pub mod model;
pub mod paths;
pub mod sessions;
pub mod settings;
pub mod sse;
pub mod tools;
