use std::fs;
use std::io::Read;
use std::path::Path;
#[cfg(windows)]
use std::process::{Command, Stdio};
#[cfg(windows)]
use std::thread;
#[cfg(windows)]
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::paths::{is_within_workspace, resolve_against_workspace};

const READ_CHAR_LIMIT: usize = 200_000;
const LIST_LIMIT: usize = 500;
#[cfg(windows)]
const OUTPUT_CHAR_LIMIT: usize = 100_000;
#[cfg(windows)]
const SHELL_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolOutcome {
    pub content: String,
    pub is_error: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolvedTool {
    ReadFile { full_path: String },
    WriteFile { full_path: String, content: String },
    ListDir { full_path: String },
    RunShell { command: String, cwd: String },
}

pub fn perform_tool(workspace: &str, name: &str, arguments: &str, user_confirmed: bool) -> ToolOutcome {
    match gate(workspace, name, arguments, user_confirmed) {
        Ok(resolved) => execute(resolved),
        Err(reason) => ToolOutcome {
            content: reason,
            is_error: true,
        },
    }
}

pub fn gate(workspace: &str, name: &str, arguments: &str, user_confirmed: bool) -> Result<ResolvedTool, String> {
    let parsed = parse_arguments(arguments);
    let risky = is_risky(name, workspace, parsed.as_ref());
    if risky && !user_confirmed {
        return Err("denied by user".to_string());
    }
    match name {
        "read_file" => {
            let path = required_string(parsed.as_ref(), "path")?;
            Ok(ResolvedTool::ReadFile {
                full_path: resolve_against_workspace(workspace, &path),
            })
        }
        "write_file" => {
            let path = required_string(parsed.as_ref(), "path")?;
            let content = required_string(parsed.as_ref(), "content")?;
            Ok(ResolvedTool::WriteFile {
                full_path: resolve_against_workspace(workspace, &path),
                content,
            })
        }
        "list_dir" => {
            let path = required_string(parsed.as_ref(), "path")?;
            Ok(ResolvedTool::ListDir {
                full_path: resolve_against_workspace(workspace, &path),
            })
        }
        "run_shell" => {
            let command = required_string(parsed.as_ref(), "command")?;
            if command.trim().is_empty() {
                return Err("명령이 비어 있습니다.".to_string());
            }
            if command.contains('\0') {
                return Err("명령에 널 문자가 있습니다.".to_string());
            }
            Ok(ResolvedTool::RunShell {
                command,
                cwd: resolve_against_workspace(workspace, "."),
            })
        }
        _ => Err(format!("지원하지 않는 도구입니다: {name}")),
    }
}

pub fn powershell_script(command: &str) -> String {
    format!(
        "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false\r\n$OutputEncoding = [Console]::OutputEncoding\r\n{command}"
    )
}

fn is_risky(name: &str, workspace: &str, arguments: Option<&Value>) -> bool {
    match name {
        "write_file" | "run_shell" => true,
        "read_file" | "list_dir" => match string_field(arguments, "path") {
            Some(path) => !is_within_workspace(workspace, &path),
            None => true,
        },
        _ => true,
    }
}

fn parse_arguments(arguments: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(arguments).ok()?;
    if value.is_object() {
        Some(value)
    } else {
        None
    }
}

fn string_field(arguments: Option<&Value>, key: &str) -> Option<String> {
    arguments
        .and_then(|value| value.get(key))
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn required_string(arguments: Option<&Value>, key: &str) -> Result<String, String> {
    string_field(arguments, key).ok_or_else(|| format!("인자 `{key}`가 필요합니다."))
}

fn execute(tool: ResolvedTool) -> ToolOutcome {
    match tool {
        ResolvedTool::ReadFile { full_path } => read_file(Path::new(&full_path)),
        ResolvedTool::WriteFile { full_path, content } => write_file(Path::new(&full_path), &content),
        ResolvedTool::ListDir { full_path } => list_dir(Path::new(&full_path)),
        ResolvedTool::RunShell { command, cwd } => run_shell(&command, Path::new(&cwd)),
    }
}

pub fn read_file(path: &Path) -> ToolOutcome {
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) => return error_outcome(format!("파일을 열 수 없습니다: {error}")),
    };
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        if buffer.len() >= READ_CHAR_LIMIT {
            break;
        }
        match file.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                let room = READ_CHAR_LIMIT - buffer.len();
                let take = count.min(room);
                if buffer.len() < 8192 && chunk[..take].contains(&0) {
                    return error_outcome("이진 파일은 읽지 않습니다.".to_string());
                }
                buffer.extend_from_slice(&chunk[..take]);
            }
            Err(error) => return error_outcome(format!("파일을 읽지 못했습니다: {error}")),
        }
    }
    let mut text = String::from_utf8_lossy(&buffer).into_owned();
    if text.len() > READ_CHAR_LIMIT {
        text.truncate(READ_CHAR_LIMIT);
        text.push_str("\n…truncated");
    }
    ToolOutcome {
        content: text,
        is_error: false,
    }
}

pub fn write_file(path: &Path, content: &str) -> ToolOutcome {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(error) = fs::create_dir_all(parent) {
                return error_outcome(format!("폴더를 만들 수 없습니다: {error}"));
            }
        }
    }
    match fs::write(path, content.as_bytes()) {
        Ok(()) => ToolOutcome {
            content: format!("wrote {} bytes to {}", content.len(), path.display()),
            is_error: false,
        },
        Err(error) => error_outcome(format!("파일을 쓰지 못했습니다: {error}")),
    }
}

pub fn list_dir(path: &Path) -> ToolOutcome {
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(error) => return error_outcome(format!("폴더를 열 수 없습니다: {error}")),
    };
    let mut names = Vec::new();
    for entry in entries {
        if names.len() >= LIST_LIMIT {
            names.push("…truncated".to_string());
            break;
        }
        let Ok(entry) = entry else {
            continue;
        };
        let mut name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_dir() {
            name.push('\\');
        }
        names.push(name);
    }
    names.sort();
    ToolOutcome {
        content: if names.is_empty() {
            "(empty)".to_string()
        } else {
            names.join("\n")
        },
        is_error: false,
    }
}

pub fn run_shell(command: &str, cwd: &Path) -> ToolOutcome {
    #[cfg(not(windows))]
    {
        let _ = (command, cwd);
        return error_outcome("run_shell is only available on Windows.".to_string());
    }
    #[cfg(windows)]
    {
        run_powershell(command, cwd)
    }
}

#[cfg(windows)]
fn run_powershell(command: &str, cwd: &Path) -> ToolOutcome {
    if !cwd.is_dir() {
        return error_outcome(format!("작업 폴더가 없습니다: {}", cwd.display()));
    }
    let script = powershell_script(command);
    let mut child = match Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &script,
        ])
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => return error_outcome(format!("PowerShell을 시작하지 못했습니다: {error}")),
    };

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_handle = thread::spawn(move || read_limited(stdout, OUTPUT_CHAR_LIMIT));
    let stderr_handle = thread::spawn(move || read_limited(stderr, OUTPUT_CHAR_LIMIT));
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() > SHELL_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(30)),
            Err(error) => return error_outcome(format!("PowerShell 대기 실패: {error}")),
        }
    };
    let stdout_text = stdout_handle.join().unwrap_or_default();
    let stderr_text = stderr_handle.join().unwrap_or_default();
    let Some(status) = status else {
        return error_outcome(format!(
            "명령이 {}초 안에 끝나지 않아 중단했습니다.\nstdout:\n{stdout_text}\nstderr:\n{stderr_text}",
            SHELL_TIMEOUT.as_secs()
        ));
    };
    let mut content = format!("exit code: {}\nstdout:\n{stdout_text}\nstderr:\n{stderr_text}", status.code().unwrap_or(-1));
    if content.chars().count() > OUTPUT_CHAR_LIMIT {
        content = content.chars().take(OUTPUT_CHAR_LIMIT).collect();
        content.push_str("\n…truncated");
    }
    ToolOutcome {
        content,
        is_error: !status.success(),
    }
}

#[cfg(windows)]
fn read_limited(reader: Option<impl Read + Send>, max_bytes: usize) -> String {
    let Some(mut reader) = reader else {
        return String::new();
    };
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        if buffer.len() >= max_bytes {
            break;
        }
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                let room = max_bytes - buffer.len();
                buffer.extend_from_slice(&chunk[..count.min(room)]);
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

fn error_outcome(content: String) -> ToolOutcome {
    ToolOutcome { content, is_error: true }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_file_without_confirmation_is_denied_and_not_executed() {
        let outcome = perform_tool(
            r"C:\work",
            "write_file",
            r#"{"path":"secret.txt","content":"pwned"}"#,
            false,
        );
        assert!(outcome.is_error);
        assert_eq!(outcome.content, "denied by user");
    }

    #[test]
    fn run_shell_without_confirmation_is_denied() {
        let error = gate(
            r"C:\work",
            "run_shell",
            r#"{"command":"Remove-Item C:\\Windows"}"#,
            false,
        )
        .unwrap_err();
        assert_eq!(error, "denied by user");
    }

    #[test]
    fn approved_run_shell_keeps_the_exact_command() {
        let resolved = gate(
            r"C:\work",
            "run_shell",
            r#"{"command":"Get-ChildItem \"C:\\Program Files\""}"#,
            true,
        )
        .unwrap();
        match resolved {
            ResolvedTool::RunShell { command, cwd } => {
                assert_eq!(command, "Get-ChildItem \"C:\\Program Files\"");
                assert_eq!(cwd, r"C:\work");
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn read_inside_workspace_does_not_require_confirmation() {
        let resolved = gate(r"C:\work", "read_file", r#"{"path":"notes\\a.txt"}"#, false).unwrap();
        assert_eq!(
            resolved,
            ResolvedTool::ReadFile {
                full_path: r"C:\work\notes\a.txt".to_string()
            }
        );
    }

    #[test]
    fn read_outside_workspace_is_denied_until_confirmed() {
        let error = gate(r"C:\work", "read_file", r#"{"path":"..\\..\\Windows\\win.ini"}"#, false).unwrap_err();
        assert_eq!(error, "denied by user");
        let resolved = gate(r"C:\work", "read_file", r#"{"path":"..\\..\\Windows\\win.ini"}"#, true).unwrap();
        assert_eq!(
            resolved,
            ResolvedTool::ReadFile {
                full_path: r"C:\Windows\win.ini".to_string()
            }
        );
    }

    #[test]
    fn powershell_script_ends_with_the_exact_command() {
        let command = "Write-Output \"hello $env:USERNAME\"";
        let script = powershell_script(command);
        assert!(script.ends_with(command));
    }

    #[test]
    fn write_and_read_roundtrip_on_disk() {
        let dir = std::env::temp_dir().join(format!("agent-desk-files-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("note.txt");
        let written = write_file(&path, "안녕");
        assert!(!written.is_error, "{}", written.content);
        let read = read_file(&path);
        assert_eq!(read.content, "안녕");
        let listed = list_dir(&dir);
        assert!(listed.content.contains("note.txt"));
        let _ = fs::remove_dir_all(&dir);
    }
}
