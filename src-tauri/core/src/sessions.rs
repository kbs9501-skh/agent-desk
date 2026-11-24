use std::path::Path;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::model::{ConversationMessage, ToolCall};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredStep {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub title: String,
    pub detail: String,
    pub created_at: i64,
}

pub struct SessionStore {
    conn: Connection,
}

impl SessionStore {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let conn = Connection::open(path).map_err(|error| error.to_string())?;
        conn.busy_timeout(std::time::Duration::from_secs(3))
            .map_err(|error| error.to_string())?;
        conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                tool_calls TEXT,
                tool_call_id TEXT,
                name TEXT,
                created_at INTEGER NOT NULL,
                FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS steps (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                status TEXT NOT NULL,
                title TEXT NOT NULL,
                detail TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            ",
        )
        .map_err(|error| error.to_string())?;
        Ok(Self { conn })
    }

    pub fn list(&self) -> Result<Vec<SessionSummary>, String> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT id, title, created_at, updated_at FROM sessions ORDER BY updated_at DESC",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok(SessionSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    created_at: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
    }

    pub fn create(&self, title: &str) -> Result<SessionSummary, String> {
        let now = now_ms();
        let session = SessionSummary {
            id: Uuid::new_v4().to_string(),
            title: title.to_string(),
            created_at: now,
            updated_at: now,
        };
        self.conn
            .execute(
                "INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
                params![session.id, session.title, session.created_at, session.updated_at],
            )
            .map_err(|error| error.to_string())?;
        Ok(session)
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM sessions WHERE id = ?1", params![id])
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn set_title(&self, id: &str, title: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE sessions SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![title, now_ms(), id],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn append_message(&self, session_id: &str, id: &str, message: &ConversationMessage) -> Result<(), String> {
        let tool_calls = if message.tool_calls.is_empty() {
            None
        } else {
            Some(serde_json::to_string(&message.tool_calls).map_err(|error| error.to_string())?)
        };
        let now = now_ms();
        self.conn
            .execute(
                "INSERT INTO messages (id, session_id, role, content, tool_calls, tool_call_id, name, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id,
                    session_id,
                    message.role,
                    message.content,
                    tool_calls,
                    message.tool_call_id,
                    message.name,
                    now
                ],
            )
            .map_err(|error| error.to_string())?;
        self.touch(session_id)
    }

    pub fn messages(&self, session_id: &str) -> Result<Vec<(String, ConversationMessage)>, String> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT id, role, content, tool_calls, tool_call_id, name
                 FROM messages WHERE session_id = ?1 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![session_id], |row| {
                let id: String = row.get(0)?;
                let tool_calls_text: Option<String> = row.get(3)?;
                Ok((
                    id,
                    ConversationMessage {
                        role: row.get(1)?,
                        content: row.get(2)?,
                        tool_calls: Vec::new(),
                        tool_call_id: row.get(4)?,
                        name: row.get(5)?,
                    },
                    tool_calls_text,
                ))
            })
            .map_err(|error| error.to_string())?;
        let mut messages = Vec::new();
        for row in rows {
            let (id, mut message, tool_calls_text) = row.map_err(|error| error.to_string())?;
            if let Some(text) = tool_calls_text {
                message.tool_calls = serde_json::from_str::<Vec<ToolCall>>(&text).map_err(|error| error.to_string())?;
            }
            messages.push((id, message));
        }
        Ok(messages)
    }

    pub fn upsert_step(&self, session_id: &str, step: &StoredStep) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO steps (id, session_id, kind, status, title, detail, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                    status = excluded.status,
                    title = excluded.title,
                    detail = excluded.detail",
                params![
                    step.id,
                    session_id,
                    step.kind,
                    step.status,
                    step.title,
                    step.detail,
                    step.created_at
                ],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn steps(&self, session_id: &str) -> Result<Vec<StoredStep>, String> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT id, kind, status, title, detail, created_at
                 FROM steps WHERE session_id = ?1 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![session_id], |row| {
                Ok(StoredStep {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    status: row.get(2)?,
                    title: row.get(3)?,
                    detail: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())
    }

    fn touch(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE sessions SET updated_at = ?1 WHERE id = ?2",
                params![now_ms(), id],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("agent-desk-sessions-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("sessions.db")
    }

    #[test]
    fn session_messages_roundtrip_without_a_secret_column() {
        let path = temp_db();
        let store = SessionStore::open(&path).unwrap();
        let columns: Vec<String> = {
            let mut statement = store.conn.prepare("PRAGMA table_info(messages)").unwrap();
            let rows = statement
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap();
            rows.map(|row| row.unwrap()).collect()
        };
        assert!(columns.iter().any(|column| column == "content"));
        assert!(!columns.iter().any(|column| {
            let lower = column.to_lowercase();
            lower.contains("key") || lower.contains("secret") || lower.contains("password")
        }));

        let session = store.create("새 작업").unwrap();
        let message = ConversationMessage {
            role: "user".to_string(),
            content: "보고서 초안을 작성해 줘".to_string(),
            tool_calls: Vec::new(),
            tool_call_id: None,
            name: None,
        };
        store.append_message(&session.id, "m1", &message).unwrap();
        let loaded = store.messages(&session.id).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].1.content, "보고서 초안을 작성해 줘");
        store.delete(&session.id).unwrap();
        assert!(store.messages(&session.id).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn steps_upsert_keeps_the_latest_status() {
        let path = temp_db();
        let store = SessionStore::open(&path).unwrap();
        let session = store.create("새 작업").unwrap();
        let step = StoredStep {
            id: "s1".to_string(),
            kind: "tool".to_string(),
            status: "approval_pending".to_string(),
            title: "write_file".to_string(),
            detail: r"C:\work\a.txt".to_string(),
            created_at: 10,
        };
        store.upsert_step(&session.id, &step).unwrap();
        let mut done = step.clone();
        done.status = "denied".to_string();
        done.created_at = 99;
        store.upsert_step(&session.id, &done).unwrap();
        let steps = store.steps(&session.id).unwrap();
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].status, "denied");
        assert_eq!(steps[0].created_at, 10);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
