use keyring::Entry;

const SERVICE_NAME: &str = "com.thehatim8.kitmail";

pub fn set_password(account_id: &str, password: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| format!("Failed to initialize keyring entry: {e}"))?;
    entry
        .set_password(password)
        .map_err(|e| format!("Failed to store password in OS keyring: {e}"))
}

pub fn get_password(account_id: &str) -> Result<String, String> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| format!("Failed to initialize keyring entry: {e}"))?;
    entry
        .get_password()
        .map_err(|e| format!("Failed to read password from OS keyring: {e}"))
}

pub fn delete_password(account_id: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| format!("Failed to initialize keyring entry: {e}"))?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete password from OS keyring: {e}")),
    }
}
