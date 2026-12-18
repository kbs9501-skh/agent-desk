//! Windows path rules for a Windows-only desktop app.
//! Lexical normalization only: symlinks are not a security boundary.

pub fn is_windows_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    if path.starts_with("\\\\") || path.starts_with("//") {
        return true;
    }
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

pub fn normalize_windows_path(input: &str) -> String {
    let replaced = input.replace('/', "\\");
    let (prefix, rest) = if replaced.starts_with("\\\\") {
        ("\\\\".to_string(), replaced[2..].to_string())
    } else if replaced.len() >= 2 && replaced.as_bytes()[0].is_ascii_alphabetic() && replaced.as_bytes()[1] == b':'
    {
        (replaced[..2].to_string(), replaced[2..].to_string())
    } else {
        (String::new(), replaced)
    };

    let mut parts: Vec<String> = Vec::new();
    for part in rest.split('\\') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if parts.last().is_some_and(|last| last != "..") {
                parts.pop();
            } else if prefix.is_empty() {
                parts.push("..".to_string());
            }
            continue;
        }
        parts.push(part.to_string());
    }

    if prefix.is_empty() {
        parts.join("\\")
    } else if prefix.starts_with("\\\\") {
        format!("{prefix}{}", parts.join("\\"))
    } else {
        format!("{prefix}\\{}", parts.join("\\"))
    }
}

pub fn resolve_against_workspace(workspace: &str, requested: &str) -> String {
    if is_windows_absolute(requested) {
        normalize_windows_path(requested)
    } else {
        let root = normalize_windows_path(workspace).trim_end_matches('\\').to_string();
        normalize_windows_path(&format!("{root}\\{requested}"))
    }
}

pub fn is_within_workspace(workspace: &str, requested: &str) -> bool {
    if workspace.trim().is_empty() {
        return false;
    }
    let root = normalize_windows_path(workspace)
        .trim_end_matches('\\')
        .to_lowercase();
    let full = resolve_against_workspace(workspace, requested)
        .trim_end_matches('\\')
        .to_lowercase();
    full == root || full.starts_with(&format!("{root}\\"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_file_stays_inside_workspace() {
        assert!(is_within_workspace(r"C:\work", r"notes\a.txt"));
        assert_eq!(
            resolve_against_workspace(r"C:\work", r"notes\a.txt"),
            r"C:\work\notes\a.txt"
        );
    }

    #[test]
    fn parent_segments_escape() {
        assert!(!is_within_workspace(r"C:\work", r"..\Windows\win.ini"));
        assert_eq!(
            resolve_against_workspace(r"C:\work", r"C:\work\..\Windows\system.ini"),
            r"C:\Windows\system.ini"
        );
    }

    #[test]
    fn sibling_prefix_is_not_inside() {
        assert!(!is_within_workspace(r"C:\work", r"C:\workspace\a.txt"));
    }

    #[test]
    fn mixed_slashes_and_case_fold() {
        assert!(is_within_workspace(r"c:\work", "Notes/A.txt"));
        assert_eq!(
            normalize_windows_path(r"C:\work\.\a\..\b"),
            r"C:\work\b"
        );
    }

    #[test]
    fn unc_outside_workspace_escapes() {
        assert!(!is_within_workspace(r"C:\work", r"\\server\share\a.txt"));
    }
}
