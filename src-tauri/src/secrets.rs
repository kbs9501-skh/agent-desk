//! Windows Credential Manager access. The API key is never written to a file here.

use zeroize::Zeroize;

#[cfg(windows)]
const SERVICE: &str = "agent-desk";
#[cfg(windows)]
const ACCOUNT: &str = "openai-compatible-api-key";

pub fn store_api_key(key: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|error| error.to_string())?;
        entry.set_password(key).map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = key;
        Err("API 키는 Windows 자격 증명 관리자에만 저장합니다.".to_string())
    }
}

pub fn load_api_key() -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|error| error.to_string())?;
        match entry.get_password() {
            Ok(mut password) => {
                if password.trim().is_empty() {
                    password.zeroize();
                    Ok(None)
                } else {
                    Ok(Some(password))
                }
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

pub fn clear_api_key() -> Result<(), String> {
    #[cfg(windows)]
    {
        let entry = keyring::Entry::new(SERVICE, ACCOUNT).map_err(|error| error.to_string())?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        Ok(())
    }
}

pub fn has_api_key() -> Result<bool, String> {
    let mut key = load_api_key()?;
    let present = key.is_some();
    if let Some(value) = key.as_mut() {
        value.zeroize();
    }
    Ok(present)
}
