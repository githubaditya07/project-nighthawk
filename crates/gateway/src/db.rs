use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    FromRow, SqlitePool,
};
use std::path::Path;
use uuid::Uuid;

pub const DEMO_USER_ID: &str = "00000000-0000-0000-0000-000000000001";
pub const DEMO_EMAIL: &str = "demo@nighthawk.io";
pub const MESH_USER_ID: &str = "00000000-0000-0000-0000-000000000003";
pub const MESH_EMAIL: &str = "mesh@nighthawk.io";
pub const DEMO_PASSWORD: &str = "Nighthawk@2026";
pub const DEMO_DISPLAY_NAME: &str = "Team StrawHats";
pub const DEMO_SAFE_PIN: &str = "1234";

pub const GB: u64 = 1024 * 1024 * 1024;
pub const TB: u64 = 1024 * GB;

pub fn plan_details(plan_id: &str) -> (&'static str, &'static str, u64, u64) {
    match plan_id {
        "vault_plus" => ("vault_plus", "Vault Plus", 250 * GB, 99),
        "vault_pro" => ("vault_pro", "Vault Pro", 2 * TB, 349),
        "studio_mesh" => ("studio_mesh", "Team / Studio Mesh", 10 * TB, 1499),
        _ => ("starter_free", "Starter Free", 15 * GB, 0),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct UserRow {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub password_hash: String,
    pub plan_id: String,
    pub storage_limit_bytes: i64,
    pub safe_pin_hash: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserPublic {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub plan_id: String,
    pub plan_name: String,
    pub storage_limit_bytes: u64,
    pub logical_used_bytes: u64,
    pub physical_mesh_bytes: u64,
    pub replication_3x_equivalent_bytes: u64,
    pub has_safe_pin: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct VaultFileRow {
    pub file_id: String,
    pub user_id: String,
    pub filename: String,
    pub mime_type: String,
    pub original_size: i64,
    pub original_blake3: String,
    pub merkle_root: String,
    pub encrypted_client_side: i64,
    pub exif_stripped: i64,
    pub in_locked_safe: i64,
    pub starred: i64,
    pub archived: i64,
    pub trashed: i64,
    pub local_offloaded: i64,
    pub album: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultFileDto {
    pub file_id: String,
    pub user_id: String,
    pub filename: String,
    pub mime_type: String,
    pub original_size: u64,
    pub original_blake3: String,
    pub merkle_root: String,
    pub encrypted_client_side: bool,
    pub exif_stripped: bool,
    pub in_locked_safe: bool,
    pub starred: bool,
    pub archived: bool,
    pub trashed: bool,
    pub local_offloaded: bool,
    pub album: Option<String>,
    pub created_at: String,
}

impl From<VaultFileRow> for VaultFileDto {
    fn from(r: VaultFileRow) -> Self {
        Self {
            file_id: r.file_id,
            user_id: r.user_id,
            filename: r.filename,
            mime_type: r.mime_type,
            original_size: r.original_size.max(0) as u64,
            original_blake3: r.original_blake3,
            merkle_root: r.merkle_root,
            encrypted_client_side: r.encrypted_client_side != 0,
            exif_stripped: r.exif_stripped != 0,
            in_locked_safe: r.in_locked_safe != 0,
            starred: r.starred != 0,
            archived: r.archived != 0,
            trashed: r.trashed != 0,
            local_offloaded: r.local_offloaded != 0,
            album: r.album,
            created_at: r.created_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct ShareLinkRow {
    pub token: String,
    pub file_id: String,
    pub user_id: String,
    pub expires_at: Option<String>,
    pub max_views: Option<i64>,
    pub current_views: i64,
    pub revoked: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct SecurityAuditRow {
    pub id: i64,
    pub user_id: Option<String>,
    pub event_type: String,
    pub severity: String,
    pub details: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct TransferRow {
    pub id: String,
    pub file_id: String,
    pub sender_email: String,
    pub recipient_email: String,
    pub filename: String,
    pub original_size: i64,
    pub original_blake3: String,
    pub merkle_root: String,
    pub encrypted_client_side: i64,
    pub status: String,
    pub shards_at_receive: Option<i64>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JwtClaims {
    pub sub: String,
    pub email: String,
    pub exp: usize,
}

fn jwt_secret() -> String {
    std::env::var("JWT_SECRET")
        .or_else(|_| std::env::var("NIGHTHAWK_JWT_SECRET"))
        .unwrap_or_else(|_| "nighthawk-rs84-blake3-dev-jwt-secret-2026".to_string())
}

pub fn create_jwt(user_id: &str, email: &str) -> Result<String, String> {
    let exp = (chrono::Utc::now() + chrono::Duration::days(7)).timestamp() as usize;
    let claims = JwtClaims {
        sub: user_id.to_string(),
        email: email.to_string(),
        exp,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(jwt_secret().as_bytes()),
    )
    .map_err(|e| format!("JWT encoding failed: {}", e))
}

pub fn decode_jwt(token: &str) -> Result<JwtClaims, String> {
    let data = decode::<JwtClaims>(
        token,
        &DecodingKey::from_secret(jwt_secret().as_bytes()),
        &Validation::default(),
    )
    .map_err(|e| format!("Invalid or expired token: {}", e))?;
    Ok(data.claims)
}

pub fn hash_secret(secret: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(secret.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("Argon2id hashing failed: {}", e))
}

pub fn verify_secret(secret: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(secret.as_bytes(), &parsed)
        .is_ok()
}

pub async fn init_db(data_dir: &Path) -> Result<SqlitePool, String> {
    tokio::fs::create_dir_all(data_dir)
        .await
        .map_err(|e| format!("Failed creating data dir: {}", e))?;

    let db_path = data_dir.join("nighthawk.db");
    let opts = SqliteConnectOptions::new()
        .filename(&db_path)
        .create_if_missing(true);

    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(opts)
        .await
        .map_err(|e| format!("Failed connecting to SQLite {}: {}", db_path.display(), e))?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            plan_id TEXT NOT NULL DEFAULT 'starter_free',
            storage_limit_bytes INTEGER NOT NULL DEFAULT 16106127360,
            safe_pin_hash TEXT,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Migration users failed: {}", e))?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS vault_files (
            file_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            original_size INTEGER NOT NULL,
            original_blake3 TEXT NOT NULL,
            merkle_root TEXT NOT NULL,
            encrypted_client_side INTEGER NOT NULL DEFAULT 0,
            exif_stripped INTEGER NOT NULL DEFAULT 0,
            in_locked_safe INTEGER NOT NULL DEFAULT 0,
            starred INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            trashed INTEGER NOT NULL DEFAULT 0,
            local_offloaded INTEGER NOT NULL DEFAULT 0,
            album TEXT,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Migration vault_files failed: {}", e))?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS share_links (
            token TEXT PRIMARY KEY,
            file_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            expires_at TEXT,
            max_views INTEGER,
            current_views INTEGER NOT NULL DEFAULT 0,
            revoked INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Migration share_links failed: {}", e))?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS security_audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT,
            event_type TEXT NOT NULL,
            severity TEXT NOT NULL,
            details TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Migration security_audit_logs failed: {}", e))?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS transfers (
            id TEXT PRIMARY KEY,
            file_id TEXT NOT NULL,
            sender_email TEXT NOT NULL,
            recipient_email TEXT NOT NULL,
            filename TEXT NOT NULL,
            original_size INTEGER NOT NULL,
            original_blake3 TEXT NOT NULL,
            merkle_root TEXT NOT NULL,
            encrypted_client_side INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL,
            shards_at_receive INTEGER,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await
    .map_err(|e| format!("Migration transfers failed: {}", e))?;

    let _ = sqlx::query(
        "ALTER TABLE transfers ADD COLUMN encrypted_client_side INTEGER NOT NULL DEFAULT 0",
    )
    .execute(&pool)
    .await;

    // Seed default demo user + 3-Laptop Role Accounts if missing
    let seeded_accounts = [
        (DEMO_USER_ID, DEMO_EMAIL, DEMO_DISPLAY_NAME),
        (
            "00000000-0000-0000-0000-000000000002",
            "user1@nighthawk.io",
            "User 1 (Sender)",
        ),
        (
            "00000000-0000-0000-0000-000000000003",
            "mesh@nighthawk.io",
            "Middleman Mesh (12 Nodes)",
        ),
        (
            "00000000-0000-0000-0000-000000000004",
            "user2@nighthawk.io",
            "User 2 (Receiver)",
        ),
    ];

    let (_, _, limit, _) = plan_details("starter_free");
    for (uid, email, disp_name) in seeded_accounts {
        let existing: Option<(String,)> =
            sqlx::query_as("SELECT id FROM users WHERE email = ?")
                .bind(email)
                .fetch_optional(&pool)
                .await
                .map_err(|e| format!("Seeded user check failed: {}", e))?;

        if existing.is_none() {
            let pw_hash = hash_secret(DEMO_PASSWORD)?;
            let pin_hash = hash_secret(DEMO_SAFE_PIN)?;
            let now = chrono::Utc::now().to_rfc3339();
            sqlx::query(
                r#"
                INSERT INTO users (id, email, display_name, password_hash, plan_id, storage_limit_bytes, safe_pin_hash, created_at)
                VALUES (?, ?, ?, ?, 'starter_free', ?, ?, ?)
                "#,
            )
            .bind(uid)
            .bind(email)
            .bind(disp_name)
            .bind(pw_hash)
            .bind(limit as i64)
            .bind(pin_hash)
            .bind(now)
            .execute(&pool)
            .await
            .map_err(|e| format!("Seeding user {} failed: {}", email, e))?;
        }
    }

    Ok(pool)
}

pub async fn log_security_event(
    pool: &SqlitePool,
    user_id: Option<&str>,
    event_type: &str,
    severity: &str,
    details: &str,
) {
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO security_audit_logs (user_id, event_type, severity, details, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(event_type)
    .bind(severity)
    .bind(details)
    .bind(now)
    .execute(pool)
    .await;
}

pub async fn get_user_quota(
    pool: &SqlitePool,
    user_id: &str,
) -> Result<(String, String, u64, u64), String> {
    let user: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("Failed loading user quota: {}", e))?;

    let (plan_id, plan_name, limit_bytes) = if let Some(u) = user {
        let (pid, pname, default_lim, _) = plan_details(&u.plan_id);
        let lim = if u.storage_limit_bytes > 0 {
            u.storage_limit_bytes as u64
        } else {
            default_lim
        };
        (pid.to_string(), pname.to_string(), lim)
    } else {
        let (pid, pname, default_lim, _) = plan_details("starter_free");
        (pid.to_string(), pname.to_string(), default_lim)
    };

    let used_row: (Option<i64>,) = sqlx::query_as(
        "SELECT COALESCE(SUM(original_size), 0) FROM vault_files WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("Failed summing quota: {}", e))?;

    let used = used_row.0.unwrap_or(0).max(0) as u64;
    Ok((plan_id, plan_name, limit_bytes, used))
}

pub async fn build_user_public(pool: &SqlitePool, user: &UserRow) -> Result<UserPublic, String> {
    let (plan_id, plan_name, storage_limit_bytes, logical_used_bytes) =
        get_user_quota(pool, &user.id).await?;
    let physical_mesh_bytes = ((logical_used_bytes as f64) * 1.5).round() as u64;
    let replication_3x_equivalent_bytes = logical_used_bytes * 3;
    Ok(UserPublic {
        id: user.id.clone(),
        email: user.email.clone(),
        display_name: user.display_name.clone(),
        plan_id,
        plan_name,
        storage_limit_bytes,
        logical_used_bytes,
        physical_mesh_bytes,
        replication_3x_equivalent_bytes,
        has_safe_pin: user.safe_pin_hash.is_some(),
        created_at: user.created_at.clone(),
    })
}

pub fn new_uuid() -> String {
    Uuid::new_v4().to_string()
}
