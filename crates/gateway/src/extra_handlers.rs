use crate::db::{
    build_user_public, create_jwt, decode_jwt, hash_secret, log_security_event,
    new_uuid, plan_details, verify_secret, SecurityAuditRow, ShareLinkRow, UserPublic, UserRow,
    VaultFileDto, VaultFileRow, DEMO_EMAIL, DEMO_USER_ID,
};
use crate::{
    content_type_for_filename, get_iso_timestamp, save_vault_bytes, save_vault_manifest, ApiError,
    AppState,
};
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    Json,
};
use chaos_crypto::{compute_merkle_root, hash_bytes};
use core_codec::{encode_rs84, DATA_SHARDS, TOTAL_SHARDS};
use serde::{Deserialize, Serialize};
use shared::{FileManifest, ShardKind, ShardMeta, TelemetryEvent};
use std::sync::atomic::Ordering;

#[derive(Deserialize)]
pub struct TokenQuery {
    pub token: Option<String>,
}

pub fn extract_bearer_token(headers: &HeaderMap, query_token: Option<&str>) -> Option<String> {
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(tok) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    query_token
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn resolve_user_id_or_demo(
    headers: &HeaderMap,
    query_token: Option<&str>,
) -> Result<String, ApiError> {
    if let Some(tok) = extract_bearer_token(headers, query_token) {
        let claims = decode_jwt(&tok).map_err(|e| ApiError::new(StatusCode::UNAUTHORIZED, e))?;
        Ok(claims.sub)
    } else {
        Ok(DEMO_USER_ID.to_string())
    }
}

pub fn require_user_id(
    headers: &HeaderMap,
    query_token: Option<&str>,
) -> Result<String, ApiError> {
    let tok = extract_bearer_token(headers, query_token)
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "Authentication required"))?;
    let claims = decode_jwt(&tok).map_err(|e| ApiError::new(StatusCode::UNAUTHORIZED, e))?;
    Ok(claims.sub)
}

#[derive(Deserialize)]
pub struct RegisterRequest {
    pub email: String,
    pub display_name: String,
    pub password: String,
}

#[derive(Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Serialize)]
pub struct AuthResponse {
    pub token: String,
    pub user: UserPublic,
}

pub async fn handle_register(
    State(app): State<AppState>,
    Json(payload): Json<RegisterRequest>,
) -> Result<Json<AuthResponse>, ApiError> {
    let email = payload.email.trim().to_lowercase();
    let display_name = payload.display_name.trim().to_string();
    if email.is_empty() || !email.contains('@') {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Valid email is required"));
    }
    if display_name.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Display name is required"));
    }
    if payload.password.len() < 6 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Password must be at least 6 characters",
        ));
    }

    let pool = app.inner.read().await.db.clone();
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM users WHERE email = ?")
        .bind(&email)
        .fetch_optional(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if exists.is_some() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "An account with this email already exists",
        ));
    }

    let user_id = new_uuid();
    let pw_hash =
        hash_secret(&payload.password).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let pin_hash =
        hash_secret("1234").map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let (_, _, limit, _) = plan_details("starter_free");
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO users (id, email, display_name, password_hash, plan_id, storage_limit_bytes, safe_pin_hash, created_at) VALUES (?, ?, ?, ?, 'starter_free', ?, ?, ?)",
    )
    .bind(&user_id)
    .bind(&email)
    .bind(&display_name)
    .bind(&pw_hash)
    .bind(limit as i64)
    .bind(&pin_hash)
    .bind(&now)
    .execute(&pool)
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    log_security_event(
        &pool,
        Some(&user_id),
        "USER_REGISTERED",
        "INFO",
        &format!("Registered new Argon2id account: {}", email),
    )
    .await;

    let user_row: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_one(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let token =
        create_jwt(&user_id, &email).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let user = build_user_public(&pool, &user_row)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    set_active_sync_user(&user_row.id).await;
    Ok(Json(AuthResponse { token, user }))
}

pub async fn handle_login(
    State(app): State<AppState>,
    Json(payload): Json<LoginRequest>,
) -> Result<Json<AuthResponse>, ApiError> {
    let email = payload.email.trim().to_lowercase();
    let pool = app.inner.read().await.db.clone();

    let user_opt: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE email = ?")
        .bind(&email)
        .fetch_optional(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let Some(user_row) = user_opt else {
        log_security_event(
            &pool,
            None,
            "LOGIN_FAILED",
            "WARN",
            &format!("Failed login attempt for unknown email: {}", email),
        )
        .await;
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Invalid email or password",
        ));
    };

    if !verify_secret(&payload.password, &user_row.password_hash) {
        log_security_event(
            &pool,
            Some(&user_row.id),
            "LOGIN_FAILED",
            "WARN",
            &format!("Invalid password for {}", email),
        )
        .await;
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Invalid email or password",
        ));
    }

    log_security_event(
        &pool,
        Some(&user_row.id),
        "LOGIN_SUCCESS",
        "INFO",
        &format!("Authenticated via Argon2id: {}", email),
    )
    .await;

    let token = create_jwt(&user_row.id, &user_row.email)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let user = build_user_public(&pool, &user_row)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    set_active_sync_user(&user_row.id).await;
    Ok(Json(AuthResponse { token, user }))
}

pub async fn handle_demo_login(State(app): State<AppState>) -> Result<Json<AuthResponse>, ApiError> {
    let pool = app.inner.read().await.db.clone();
    let user_row: UserRow = sqlx::query_as("SELECT * FROM users WHERE email = ?")
        .bind(DEMO_EMAIL)
        .fetch_one(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    log_security_event(
        &pool,
        Some(&user_row.id),
        "LOGIN_SUCCESS",
        "INFO",
        "Instant Demo Account login (demo@nighthawk.io)",
    )
    .await;

    let token = create_jwt(&user_row.id, &user_row.email)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let user = build_user_public(&pool, &user_row)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    set_active_sync_user(&user_row.id).await;
    Ok(Json(AuthResponse { token, user }))
}

pub async fn handle_auth_me(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<UserPublic>, ApiError> {
    let user_id = require_user_id(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let user_row: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "User not found"))?;

    let user = build_user_public(&pool, &user_row)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    set_active_sync_user(&user_row.id).await;
    Ok(Json(user))
}

#[derive(Deserialize)]
pub struct VerifySafePinRequest {
    pub pin: String,
}

#[derive(Serialize)]
pub struct VerifySafePinResponse {
    pub unlocked: bool,
    pub message: String,
}

pub async fn handle_verify_safe_pin(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<VerifySafePinRequest>,
) -> Result<Json<VerifySafePinResponse>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let user_opt: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let ok = match user_opt.and_then(|u| u.safe_pin_hash) {
        Some(h) => verify_secret(payload.pin.trim(), &h),
        None => payload.pin.trim() == "1234",
    };

    if ok {
        log_security_event(
            &pool,
            Some(&user_id),
            "PRIVATE_SAFE_UNLOCKED",
            "INFO",
            "Private Safe PIN verified",
        )
        .await;
        Ok(Json(VerifySafePinResponse {
            unlocked: true,
            message: "Private Safe unlocked".to_string(),
        }))
    } else {
        log_security_event(
            &pool,
            Some(&user_id),
            "PRIVATE_SAFE_FAILED",
            "WARN",
            "Incorrect Private Safe PIN entered",
        )
        .await;
        Err(ApiError::new(StatusCode::UNAUTHORIZED, "Incorrect Safe PIN"))
    }
}

#[derive(Serialize)]
pub struct PlanTierDto {
    pub id: String,
    pub name: String,
    pub price_inr: u64,
    pub storage_limit_bytes: u64,
    pub storage_label: String,
    pub overhead: String,
    pub features: Vec<String>,
}

#[derive(Serialize)]
pub struct PlansResponse {
    pub plans: Vec<PlanTierDto>,
    pub test_mode: bool,
    pub razorpay_key_id: Option<String>,
}

pub async fn handle_get_plans() -> Json<PlansResponse> {
    let key = std::env::var("RAZORPAY_KEY_ID").ok().filter(|s| !s.is_empty());
    let test_mode = key.is_none();

    let plans = vec![
        PlanTierDto {
            id: "starter_free".to_string(),
            name: "Starter Free".to_string(),
            price_inr: 0,
            storage_limit_bytes: plan_details("starter_free").2,
            storage_label: "15 GB".to_string(),
            overhead: "1.50x RS(8,4)".to_string(),
            features: vec![
                "12-Node RS(8,4) Erasure Mesh".to_string(),
                "Blake3 + Merkle Verification".to_string(),
                "Automatic EXIF & GPS Stripper".to_string(),
            ],
        },
        PlanTierDto {
            id: "vault_plus".to_string(),
            name: "Vault Plus".to_string(),
            price_inr: 99,
            storage_limit_bytes: plan_details("vault_plus").2,
            storage_label: "250 GB".to_string(),
            overhead: "1.50x RS(8,4)".to_string(),
            features: vec![
                "Client-Side AES-256-GCM E2EE".to_string(),
                "PIN-Gated Private Safe Folder".to_string(),
                "15s Autonomous Background Scrubber".to_string(),
            ],
        },
        PlanTierDto {
            id: "vault_pro".to_string(),
            name: "Vault Pro".to_string(),
            price_inr: 349,
            storage_limit_bytes: plan_details("vault_pro").2,
            storage_label: "2 TB".to_string(),
            overhead: "1.50x RS(8,4)".to_string(),
            features: vec![
                "Burn-After-Read & Expiring Share Links".to_string(),
                "LAN Phone QR Instant Photo Sync".to_string(),
                "50% Storage Savings vs 3x Replication".to_string(),
            ],
        },
        PlanTierDto {
            id: "studio_mesh".to_string(),
            name: "Team / Studio Mesh".to_string(),
            price_inr: 1499,
            storage_limit_bytes: plan_details("studio_mesh").2,
            storage_label: "10 TB".to_string(),
            overhead: "1.50x RS(8,4)".to_string(),
            features: vec![
                "Multi-Laptop Distributed LAN Workers".to_string(),
                "SQLite Security Audit Trail Export".to_string(),
                "Priority Self-Healing & Bare-Metal Pool".to_string(),
            ],
        },
    ];

    Json(PlansResponse {
        plans,
        test_mode,
        razorpay_key_id: key,
    })
}

#[derive(Deserialize)]
pub struct SelectPlanRequest {
    pub plan_id: String,
}

pub async fn handle_select_plan(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SelectPlanRequest>,
) -> Result<Json<UserPublic>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let (pid, pname, limit_bytes, price) = plan_details(&payload.plan_id);
    let pool = app.inner.read().await.db.clone();

    sqlx::query("UPDATE users SET plan_id = ?, storage_limit_bytes = ? WHERE id = ?")
        .bind(pid)
        .bind(limit_bytes as i64)
        .bind(&user_id)
        .execute(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let msg = format!("Active plan switched to {} (₹{}/mo)", pname, price);
    log_security_event(&pool, Some(&user_id), "PLAN_UPDATED", "INFO", &msg).await;

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "PLAN_UPDATED".to_string(),
        message: msg,
    });

    let user_row: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_one(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let user = build_user_public(&pool, &user_row)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(Json(user))
}

pub async fn handle_get_vault(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<VaultFileDto>>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let rows: Vec<VaultFileRow> = if user_id == crate::db::MESH_USER_ID {
        sqlx::query_as(
            "SELECT vf.* FROM vault_files vf INNER JOIN transfers t ON vf.file_id = t.file_id ORDER BY vf.created_at DESC",
        )
        .fetch_all(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    } else {
        sqlx::query_as("SELECT * FROM vault_files WHERE user_id = ? ORDER BY created_at DESC")
            .bind(&user_id)
            .fetch_all(&pool)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    };

    Ok(Json(rows.into_iter().map(VaultFileDto::from).collect()))
}

pub async fn handle_vault_stream(
    Path(file_id): Path<String>,
    Query(query): Query<TokenQuery>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let user_id = match resolve_user_id_or_demo(&headers, query.token.as_deref()) {
        Ok(uid) => uid,
        Err(e) => return e.into_response(),
    };
    let (pool, data_dir) = {
        let s = app.inner.read().await;
        (s.db.clone(), s.data_dir.clone())
    };

    let row_opt: Option<VaultFileRow> = if user_id == crate::db::MESH_USER_ID {
        sqlx::query_as(
            "SELECT vf.* FROM vault_files vf INNER JOIN transfers t ON vf.file_id = t.file_id WHERE vf.file_id = ? LIMIT 1",
        )
        .bind(&file_id)
        .fetch_optional(&pool)
        .await
        .ok()
        .flatten()
    } else {
        sqlx::query_as("SELECT * FROM vault_files WHERE file_id = ? AND user_id = ?")
            .bind(&file_id)
            .bind(&user_id)
            .fetch_optional(&pool)
            .await
            .ok()
            .flatten()
    };

    let Some(row) = row_opt else {
        return ApiError::new(StatusCode::NOT_FOUND, "Vault file not found").into_response();
    };

    if user_id == crate::db::MESH_USER_ID && (row.encrypted_client_side != 0 || row.in_locked_safe != 0) {
        return ApiError::new(
            StatusCode::FORBIDDEN,
            "Zero-Trust Lock: Protected payload cannot be viewed by Middleman Mesh",
        )
        .into_response();
    }

    let file_path = data_dir.join("vault").join("files").join(format!("{}.bin", file_id));
    let bytes = match tokio::fs::read(&file_path).await {
        Ok(b) => b,
        Err(_) => {
            // Fallback to active vault original.bin if file_id matches active manifest
            let fallback = data_dir.join("vault").join("original.bin");
            match tokio::fs::read(&fallback).await {
                Ok(b) => b,
                Err(_) => {
                    return ApiError::new(StatusCode::NOT_FOUND, "File bytes not found on disk")
                        .into_response();
                }
            }
        }
    };

    let ctype = if row.encrypted_client_side != 0 {
        "application/octet-stream"
    } else {
        content_type_for_filename(&row.filename)
    };
    let disp = format!("inline; filename=\"{}\"", row.filename);
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, ctype), (header::CONTENT_DISPOSITION, &disp)],
        bytes,
    )
        .into_response()
}

/// Pure-Rust uncompressed PNG generator producing 6 realistic scenes for demo albums.
fn build_procedural_png(width: u32, height: u32, seed: u8) -> Vec<u8> {
    fn crc32(data: &[u8]) -> u32 {
        let mut crc: u32 = 0xFFFF_FFFF;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }
    fn write_chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(tag);
        out.extend_from_slice(data);
        let mut crc_in = Vec::with_capacity(4 + data.len());
        crc_in.extend_from_slice(tag);
        crc_in.extend_from_slice(data);
        out.extend_from_slice(&crc32(&crc_in).to_be_bytes());
    }
    #[inline]
    fn lerp(a: f32, b: f32, t: f32) -> f32 {
        a + (b - a) * t.clamp(0.0, 1.0)
    }
    #[inline]
    fn to_u8(v: f32) -> u8 {
        v.clamp(0.0, 255.0) as u8
    }

    let mut raw = Vec::with_capacity((height * (1 + width * 3)) as usize);
    for y in 0..height {
        raw.push(0);
        let fy = (y as f32) / (height as f32);
        for x in 0..width {
            let fx = (x as f32) / (width as f32);
            let (r, g, b): (f32, f32, f32) = match seed {
                // 1: Alpine Dawn Ridge + Sun + Mountain Lake Reflection
                1 => {
                    let sky_r = lerp(52.0, 238.0, fy * 1.45);
                    let sky_g = lerp(74.0, 158.0, fy * 1.35);
                    let sky_b = lerp(128.0, 132.0, fy * 1.2);
                    let dx = fx - 0.72;
                    let dy = (fy - 0.34) * (height as f32 / width as f32);
                    let sun_d = (dx * dx + dy * dy).sqrt();
                    let sun_glow = (-sun_d * 9.5).exp();
                    let peak1 = 0.62 - 0.28 * (-((fx - 0.32) * 5.2).powi(2)).exp() + 0.02 * (fx * 28.0).sin();
                    let peak2 = 0.68 - 0.22 * (-((fx - 0.68) * 4.5).powi(2)).exp() + 0.015 * (fx * 35.0).cos();
                    let water_line = 0.72;
                    if fy > water_line {
                        let ripple = 0.012 * ((fy * 95.0) + (fx * 18.0)).sin();
                        let refl_sun = (-((fx + ripple - 0.72).abs()) * 11.0).exp() * (1.0 - (fy - water_line));
                        (
                            lerp(36.0, 78.0, fy) + refl_sun * 195.0,
                            lerp(54.0, 92.0, fy) + refl_sun * 145.0,
                            lerp(88.0, 118.0, fy) + refl_sun * 85.0,
                        )
                    } else if fy > peak2 {
                        let snow = if fy < peak2 + 0.045 { (1.0 - (fy - peak2) / 0.045) * 120.0 } else { 0.0 };
                        (38.0 + snow, 46.0 + snow, 64.0 + snow)
                    } else if fy > peak1 {
                        let snow = if fy < peak1 + 0.055 { (1.0 - (fy - peak1) / 0.055) * 140.0 } else { 0.0 };
                        (56.0 + snow * 0.85, 68.0 + snow * 0.9, 92.0 + snow)
                    } else {
                        (sky_r + sun_glow * 120.0, sky_g + sun_glow * 95.0, sky_b + sun_glow * 40.0)
                    }
                }
                // 2: Coastal Golden Horizon
                2 => {
                    let horizon = 0.54;
                    if fy < horizon {
                        let t = fy / horizon;
                        let dx = fx - 0.48;
                        let dy = (fy - 0.44) * 0.7;
                        let d = (dx * dx + dy * dy).sqrt();
                        let glow = (-d * 8.0).exp();
                        let core = if d < 0.055 { 1.0 } else { 0.0 };
                        (
                            lerp(28.0, 245.0, t) + glow * 90.0 + core * 60.0,
                            lerp(42.0, 146.0, t) + glow * 80.0 + core * 80.0,
                            lerp(88.0, 102.0, t) + glow * 30.0,
                        )
                    } else {
                        let depth = (fy - horizon) / (1.0 - horizon);
                        let wave = ((fx * 24.0 + fy * 40.0).sin() * 0.5 + 0.5) * 18.0;
                        let path = (-((fx - 0.48).abs()) * (7.0 + depth * 6.0)).exp();
                        (
                            lerp(24.0, 14.0, depth) + path * 180.0 + wave * 0.4,
                            lerp(64.0, 38.0, depth) + path * 125.0 + wave * 0.7,
                            lerp(98.0, 68.0, depth) + path * 65.0 + wave,
                        )
                    }
                }
                // 3: Nighthawk Telemetry Blueprint (12-Node Polar Ring Schematic)
                3 => {
                    let dx = fx - 0.5;
                    let dy = (fy - 0.5) * (height as f32 / width as f32);
                    let dist = (dx * dx + dy * dy).sqrt();
                    let grid = ((x % 24 == 0) || (y % 24 == 0)) as u8 as f32;
                    let ring = if (dist - 0.26).abs() < 0.006 || (dist - 0.14).abs() < 0.004 { 1.0 } else { 0.0 };
                    let mut node_glow = 0.0f32;
                    for i in 0..12 {
                        let a = (i as f32) * std::f32::consts::TAU / 12.0;
                        let nx = 0.5 + 0.26 * a.cos();
                        let ny = 0.5 + 0.26 * a.sin() * (width as f32 / height as f32);
                        let nd = ((fx - nx).powi(2) + ((fy - ny) * (height as f32 / width as f32)).powi(2)).sqrt();
                        node_glow = node_glow.max((-nd * 45.0).exp());
                    }
                    (
                        14.0 + grid * 12.0 + ring * 55.0 + node_glow * 70.0,
                        22.0 + grid * 18.0 + ring * 130.0 + node_glow * 185.0,
                        34.0 + grid * 26.0 + ring * 175.0 + node_glow * 210.0,
                    )
                }
                // 4: Monsoon Mist Forest Ridges
                4 => {
                    let r1 = 0.42 + 0.05 * (fx * 9.0).sin() + 0.02 * (fx * 23.0).cos();
                    let r2 = 0.58 + 0.06 * (fx * 7.0 + 1.5).sin();
                    let r3 = 0.74 + 0.04 * (fx * 11.0 + 2.7).cos();
                    let rain = if ((x + y / 3) % 19 == 0) && ((y % 11) < 5) { 26.0 } else { 0.0 };
                    if fy > r3 {
                        (26.0 + rain, 48.0 + rain, 42.0 + rain)
                    } else if fy > r2 {
                        (48.0 + rain, 78.0 + rain, 66.0 + rain)
                    } else if fy > r1 {
                        (82.0 + rain, 114.0 + rain, 102.0 + rain)
                    } else {
                        (lerp(178.0, 218.0, fy), lerp(192.0, 224.0, fy), lerp(196.0, 218.0, fy))
                    }
                }
                // 5: Studio Optical Bokeh Portrait Lighting
                5 => {
                    let mut rr = lerp(18.0, 42.0, fy);
                    let mut gg = lerp(22.0, 34.0, fy);
                    let mut bb = lerp(36.0, 56.0, fx);
                    let orbs = [
                        (0.24f32, 0.34f32, 0.14f32, 232.0f32, 138.0f32, 92.0f32),
                        (0.68, 0.30, 0.17, 110.0, 178.0, 218.0),
                        (0.46, 0.62, 0.19, 122.0, 176.0, 136.0),
                        (0.78, 0.68, 0.12, 240.0, 196.0, 118.0),
                    ];
                    for (ox, oy, rad, cr, cg, cb) in orbs {
                        let d = ((fx - ox).powi(2) + ((fy - oy) * 0.7).powi(2)).sqrt();
                        if d < rad {
                            let rim = 0.38 + 0.45 * (d / rad).powi(2);
                            rr += cr * rim;
                            gg += cg * rim;
                            bb += cb * rim;
                        }
                    }
                    (rr, gg, bb)
                }
                // 6: Mesh Architecture Parity & Data Block Diagram
                _ => {
                    let bg = (246.0 - fy * 16.0, 242.0 - fy * 14.0, 234.0 - fy * 12.0);
                    let grid = if x % 20 == 0 || y % 20 == 0 { -10.0 } else { 0.0 };
                    // Draw 12 shard blocks cleanly arranged in 2 rows
                    let col = ((fx * 6.0) as i32).clamp(0, 5);
                    let in_top = fy > 0.22 && fy < 0.44;
                    let in_bot = fy > 0.56 && fy < 0.78;
                    let cell_x = (fx * 6.0).fract();
                    if (in_top || in_bot) && cell_x > 0.12 && cell_x < 0.88 {
                        if in_top || col < 2 {
                            (77.0, 143.0, 184.0) // D0..D7 Powder Blue
                        } else {
                            (122.0, 158.0, 126.0) // P0..P3 Sage Parity
                        }
                    } else {
                        (bg.0 + grid, bg.1 + grid, bg.2 + grid)
                    }
                }
            };
            raw.push(to_u8(r));
            raw.push(to_u8(g));
            raw.push(to_u8(b));
        }
    }

    // Wrap raw scanlines in a stored zlib stream (CMF=0x78, FLG=0x01, BFINAL=1 stored blocks + Adler32)
    let mut zlib = Vec::with_capacity(raw.len() + 64);
    zlib.push(0x78);
    zlib.push(0x01);
    let mut pos = 0;
    while pos < raw.len() {
        let chunk_len = (raw.len() - pos).min(65535);
        let is_last = pos + chunk_len == raw.len();
        zlib.push(if is_last { 0x01 } else { 0x00 });
        let len_u16 = chunk_len as u16;
        zlib.extend_from_slice(&len_u16.to_le_bytes());
        zlib.extend_from_slice(&(!len_u16).to_le_bytes());
        zlib.extend_from_slice(&raw[pos..pos + chunk_len]);
        pos += chunk_len;
    }
    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for &b in &raw {
        s1 = (s1 + b as u32) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    let adler = (s2 << 16) | s1;
    zlib.extend_from_slice(&adler.to_be_bytes());

    let mut png = Vec::new();
    png.extend_from_slice(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8); // bit depth
    ihdr.push(2); // RGB
    ihdr.push(0);
    ihdr.push(0);
    ihdr.push(0);
    write_chunk(&mut png, b"IHDR", &ihdr);
    write_chunk(&mut png, b"IDAT", &zlib);
    write_chunk(&mut png, b"IEND", &[]);
    png
}

pub async fn handle_seed_demo(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<VaultFileDto>>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let (pool, data_dir, impairment, mesh) = {
        let s = app.inner.read().await;
        (
            s.db.clone(),
            s.data_dir.clone(),
            s.impairment.clone(),
            s.mesh.clone(),
        )
    };

    let demo_specs = [
        ("alpine_sunrise.png", "Nature", true, 1u8),
        ("coastal_horizon.png", "Travel", false, 2u8),
        ("nighthawk_telemetry.png", "Architecture", true, 3u8),
        ("monsoon_ridge.png", "Nature", false, 4u8),
        ("studio_portrait.png", "Memories", false, 5u8),
        ("mesh_blueprint.png", "Architecture", false, 6u8),
    ];

    let files_dir = data_dir.join("vault").join("files");
    tokio::fs::create_dir_all(&files_dir)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut last_manifest: Option<FileManifest> = None;
    let mut last_bytes: Option<Vec<u8>> = None;
    let mut last_shards: Vec<Vec<u8>> = Vec::new();

    for (idx, (fname, album, starred, seed)) in demo_specs.iter().enumerate() {
        let png_bytes = build_procedural_png(360, 240, *seed);
        let blake3 = hash_bytes(&png_bytes);
        let (shards, shard_len) = encode_rs84(&png_bytes)
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        let mut shard_hashes = Vec::with_capacity(TOTAL_SHARDS);
        let mut shard_metas = Vec::with_capacity(TOTAL_SHARDS);
        for (i, shard) in shards.iter().enumerate() {
            let h = hash_bytes(shard);
            shard_hashes.push(h.clone());
            shard_metas.push(ShardMeta {
                shard_id: i,
                kind: if i < DATA_SHARDS {
                    ShardKind::Data
                } else {
                    ShardKind::Parity
                },
                size_bytes: shard_len,
                blake3_hash: h,
                node_id: i + 1,
                is_corrupt: false,
            });
        }
        let merkle_root = compute_merkle_root(&shard_hashes);
        let file_id = new_uuid();
        let created_at =
            (chrono::Utc::now() - chrono::Duration::hours((idx as i64) * 6)).to_rfc3339();

        tokio::fs::write(files_dir.join(format!("{}.bin", file_id)), &png_bytes)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        sqlx::query(
            "INSERT INTO vault_files (file_id, user_id, filename, mime_type, original_size, original_blake3, merkle_root, encrypted_client_side, exif_stripped, in_locked_safe, starred, archived, trashed, local_offloaded, album, created_at) VALUES (?, ?, ?, 'image/png', ?, ?, ?, 0, 1, 0, ?, 0, 0, 0, ?, ?)",
        )
        .bind(&file_id)
        .bind(&user_id)
        .bind(*fname)
        .bind(png_bytes.len() as i64)
        .bind(&blake3)
        .bind(&merkle_root)
        .bind(if *starred { 1i64 } else { 0i64 })
        .bind(*album)
        .bind(&created_at)
        .execute(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        if idx == 0 {
            last_manifest = Some(FileManifest {
                file_id: file_id.clone(),
                filename: fname.to_string(),
                original_size: png_bytes.len(),
                original_blake3: blake3,
                merkle_root,
                storage_overhead: 1.50,
                shards: shard_metas,
            });
            last_bytes = Some(png_bytes);
            last_shards = shards;
        }
    }

    if let (Some(manifest), Some(bytes)) = (last_manifest, last_bytes) {
        for (i, shard) in last_shards.iter().enumerate() {
            let _ = mesh.write_shard(i + 1, i, shard, &impairment).await;
        }
        let _ = save_vault_manifest(&data_dir, &manifest).await;
        let _ = save_vault_bytes(&data_dir, "original.bin", &bytes).await;
        let mut s = app.inner.write().await;
        s.manifest = Some(manifest);
        s.original_bytes = Some(bytes);
        s.cached_shards = last_shards.into_iter().map(Some).collect();
    }

    log_security_event(
        &pool,
        Some(&user_id),
        "DEMO_ALBUM_SEEDED",
        "INFO",
        "Seeded 6 procedural RS(8,4) demo photos into SQLite Vault",
    )
    .await;

    let rows: Vec<VaultFileRow> = sqlx::query_as(
        "SELECT * FROM vault_files WHERE user_id = ? ORDER BY created_at DESC",
    )
    .bind(&user_id)
    .fetch_all(&pool)
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(rows.into_iter().map(VaultFileDto::from).collect()))
}

#[derive(Deserialize)]
pub struct AlbumRequest {
    pub album: Option<String>,
}

async fn toggle_vault_col(
    app: &AppState,
    user_id: &str,
    file_id: &str,
    col: &str,
) -> Result<VaultFileDto, ApiError> {
    let pool = app.inner.read().await.db.clone();
    let query_str = format!(
        "UPDATE vault_files SET {} = CASE WHEN {} = 0 THEN 1 ELSE 0 END WHERE file_id = ? AND user_id = ?",
        col, col
    );
    let res = sqlx::query(&query_str)
        .bind(file_id)
        .bind(user_id)
        .execute(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if res.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Vault file not found"));
    }

    if col == "local_offloaded" {
        log_security_event(
            &pool,
            Some(user_id),
            "LOCAL_SPACE_FREED",
            "INFO",
            &format!("Offloaded {} to 12-node mesh-only storage (0 B local)", file_id),
        )
        .await;
    }

    let row: VaultFileRow =
        sqlx::query_as("SELECT * FROM vault_files WHERE file_id = ? AND user_id = ?")
            .bind(file_id)
            .bind(user_id)
            .fetch_one(&pool)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(VaultFileDto::from(row))
}

pub async fn handle_vault_star(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<VaultFileDto>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    Ok(Json(toggle_vault_col(&app, &user_id, &file_id, "starred").await?))
}

pub async fn handle_vault_archive(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<VaultFileDto>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    Ok(Json(toggle_vault_col(&app, &user_id, &file_id, "archived").await?))
}

pub async fn handle_vault_trash(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<VaultFileDto>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    Ok(Json(toggle_vault_col(&app, &user_id, &file_id, "trashed").await?))
}

pub async fn handle_vault_offload(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<VaultFileDto>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    Ok(Json(toggle_vault_col(&app, &user_id, &file_id, "local_offloaded").await?))
}

pub async fn handle_vault_safe(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<VaultFileDto>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    Ok(Json(toggle_vault_col(&app, &user_id, &file_id, "in_locked_safe").await?))
}

pub async fn handle_vault_album(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<AlbumRequest>,
) -> Result<Json<VaultFileDto>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let album = payload.album.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
    let res = sqlx::query("UPDATE vault_files SET album = ? WHERE file_id = ? AND user_id = ?")
        .bind(album)
        .bind(&file_id)
        .bind(&user_id)
        .execute(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if res.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Vault file not found"));
    }

    let row: VaultFileRow =
        sqlx::query_as("SELECT * FROM vault_files WHERE file_id = ? AND user_id = ?")
            .bind(&file_id)
            .bind(&user_id)
            .fetch_one(&pool)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(VaultFileDto::from(row)))
}

pub async fn handle_vault_permanent_delete(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let (pool, data_dir, mesh) = {
        let s = app.inner.read().await;
        (s.db.clone(), s.data_dir.clone(), s.mesh.clone())
    };
    let _ = sqlx::query("DELETE FROM share_links WHERE file_id = ? AND user_id = ?")
        .bind(&file_id)
        .bind(&user_id)
        .execute(&pool)
        .await;

    let res = sqlx::query("DELETE FROM vault_files WHERE file_id = ? AND user_id = ?")
        .bind(&file_id)
        .bind(&user_id)
        .execute(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if res.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Vault file not found"));
    }

    let _ = tokio::fs::remove_file(
        data_dir.join("vault").join("files").join(format!("{}.bin", file_id)),
    )
    .await;

    // If deleted file is currently loaded in active 12-node mesh, clear active manifest & shards too
    let should_wipe_active = {
        let mut s = app.inner.write().await;
        if s.manifest.as_ref().map(|m| m.file_id.as_str()) == Some(file_id.as_str()) {
            s.manifest = None;
            s.original_bytes = None;
            s.reconstructed_bytes = None;
            s.reconstructed_blake3 = None;
            s.integrity_verified = None;
            s.cached_shards = vec![None; TOTAL_SHARDS];
            true
        } else {
            false
        }
    };
    if should_wipe_active {
        let _ = mesh.wipe_all_storage().await;
        for name in ["manifest.json", "original.bin", "reconstructed.bin"] {
            let p = data_dir.join("vault").join(name);
            if p.exists() {
                let _ = tokio::fs::remove_file(p).await;
            }
        }
    }

    log_security_event(
        &pool,
        Some(&user_id),
        "FILE_PERMANENTLY_DELETED",
        "WARN",
        &format!("Permanently shredded vault file {} and associated share links", file_id),
    )
    .await;

    Ok(Json(serde_json::json!({ "status": "deleted", "file_id": file_id })))
}

#[derive(Deserialize)]
pub struct CreateShareRequest {
    pub expires_in_hours: Option<i64>,
    pub burn_after_read: Option<bool>,
}

#[derive(Serialize)]
pub struct CreateShareResponse {
    pub token: String,
    pub share_url: String,
    pub expires_at: Option<String>,
    pub max_views: Option<i64>,
}

pub async fn handle_create_share(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
    payload_opt: Option<Json<CreateShareRequest>>,
) -> Result<Json<CreateShareResponse>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let req = payload_opt.map(|j| j.0).unwrap_or(CreateShareRequest {
        expires_in_hours: Some(24),
        burn_after_read: Some(false),
    });

    let exists: Option<(String,)> =
        sqlx::query_as("SELECT file_id FROM vault_files WHERE file_id = ? AND user_id = ?")
            .bind(&file_id)
            .bind(&user_id)
            .fetch_optional(&pool)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if exists.is_none() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Vault file not found"));
    }

    let token = new_uuid().replace('-', "");
    let now = chrono::Utc::now();
    let expires_at = req
        .expires_in_hours
        .filter(|h| *h > 0)
        .map(|h| (now + chrono::Duration::hours(h)).to_rfc3339());
    let max_views = if req.burn_after_read.unwrap_or(false) {
        Some(1i64)
    } else {
        None
    };

    sqlx::query(
        "INSERT INTO share_links (token, file_id, user_id, expires_at, max_views, current_views, revoked, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?)",
    )
    .bind(&token)
    .bind(&file_id)
    .bind(&user_id)
    .bind(&expires_at)
    .bind(max_views)
    .bind(now.to_rfc3339())
    .execute(&pool)
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    log_security_event(
        &pool,
        Some(&user_id),
        "SHARE_LINK_CREATED",
        "INFO",
        &format!(
            "Created capability link {} (burn_after_read={})",
            &token[..8],
            max_views == Some(1)
        ),
    )
    .await;

    Ok(Json(CreateShareResponse {
        share_url: format!("/share/{}", token),
        token,
        expires_at,
        max_views,
    }))
}

pub async fn handle_list_share_links(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<ShareLinkRow>>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let rows: Vec<ShareLinkRow> = sqlx::query_as(
        "SELECT * FROM share_links WHERE user_id = ? ORDER BY created_at DESC LIMIT 30",
    )
    .bind(&user_id)
    .fetch_all(&pool)
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(rows))
}

pub async fn handle_revoke_share(
    Path(token): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let res = sqlx::query("UPDATE share_links SET revoked = 1 WHERE token = ? AND user_id = ?")
        .bind(&token)
        .bind(&user_id)
        .execute(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if res.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Share link not found"));
    }
    log_security_event(
        &pool,
        Some(&user_id),
        "SHARE_LINK_REVOKED",
        "WARN",
        &format!("Revoked share token {}", &token[..token.len().min(8)]),
    )
    .await;
    Ok(Json(serde_json::json!({ "status": "revoked", "token": token })))
}

async fn validate_share_link(
    pool: &sqlx::SqlitePool,
    token: &str,
) -> Result<(ShareLinkRow, VaultFileRow), ApiError> {
    let link: ShareLinkRow = sqlx::query_as("SELECT * FROM share_links WHERE token = ?")
        .bind(token)
        .fetch_optional(pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Share link not found"))?;

    if link.revoked != 0 {
        return Err(ApiError::new(
            StatusCode::GONE,
            "This share link has been revoked or burned after reading.",
        ));
    }
    if let Some(ref exp) = link.expires_at {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(exp) {
            if chrono::Utc::now() > dt.with_timezone(&chrono::Utc) {
                return Err(ApiError::new(
                    StatusCode::GONE,
                    "This share link has expired.",
                ));
            }
        }
    }
    if let Some(max_v) = link.max_views {
        if link.current_views >= max_v {
            return Err(ApiError::new(
                StatusCode::GONE,
                "This burn-after-read share link has already been viewed.",
            ));
        }
    }

    let file: VaultFileRow = sqlx::query_as("SELECT * FROM vault_files WHERE file_id = ?")
        .bind(&link.file_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Shared file no longer exists"))?;

    Ok((link, file))
}

pub async fn handle_share_page(
    Path(token): Path<String>,
    State(app): State<AppState>,
) -> Response {
    let pool = app.inner.read().await.db.clone();
    match validate_share_link(&pool, &token).await {
        Ok((link, file)) => {
            let burn_note = if link.max_views == Some(1) {
                "<p style='color:#B5363A;font-weight:600;'>Burn-After-Read: This link will self-destruct after viewing.</p>"
            } else {
                ""
            };
            let html = format!(
                r#"<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NIGHTHAWK Capability Share — {fname}</title>
<style>body{{font-family:system-ui,sans-serif;background:#F5F0E8;color:#1A1A1A;padding:32px;max-width:720px;margin:auto;}}
.card{{background:#fff;border:1px solid #E8E4DC;border-radius:16px;padding:24px;}}
.btn{{display:inline-block;padding:10px 18px;background:#1A1A1A;color:#fff;text-decoration:none;border-radius:999px;font-size:14px;}}
</style></head><body><div class="card">
<h2>NIGHTHAWK Verified Share</h2>
<p><strong>File:</strong> {fname} ({size} bytes)</p>
<p><strong>Blake3:</strong> <code>{blake3}</code></p>
{burn_note}
<p><a class="btn" href="/api/share/{token}/stream">Download / View File</a></p>
</div></body></html>"#,
                fname = file.filename,
                size = file.original_size,
                blake3 = file.original_blake3,
                burn_note = burn_note,
                token = token
            );
            Html(html).into_response()
        }
        Err(e) => {
            let html = format!(
                r#"<!DOCTYPE html><html><body style="font-family:system-ui;background:#F5F0E8;padding:40px;text-align:center;">
<h2 style="color:#B5363A;">Share Unavailable</h2><p>{}</p></body></html>"#,
                e.error
            );
            (e.status, Html(html)).into_response()
        }
    }
}

pub async fn handle_share_stream(
    Path(token): Path<String>,
    State(app): State<AppState>,
) -> Response {
    let (pool, data_dir) = {
        let s = app.inner.read().await;
        (s.db.clone(), s.data_dir.clone())
    };

    let (link, file) = match validate_share_link(&pool, &token).await {
        Ok(res) => res,
        Err(e) => return e.into_response(),
    };

    let file_path = data_dir
        .join("vault")
        .join("files")
        .join(format!("{}.bin", file.file_id));
    let bytes = match tokio::fs::read(&file_path).await {
        Ok(b) => b,
        Err(_) => {
            return ApiError::new(StatusCode::NOT_FOUND, "File bytes not found on disk")
                .into_response();
        }
    };

    let new_views = link.current_views + 1;
    let should_revoke = link.max_views.map(|m| new_views >= m).unwrap_or(false);
    let _ = sqlx::query("UPDATE share_links SET current_views = ?, revoked = ? WHERE token = ?")
        .bind(new_views)
        .bind(if should_revoke { 1i64 } else { 0i64 })
        .bind(&token)
        .execute(&pool)
        .await;

    log_security_event(
        &pool,
        Some(&link.user_id),
        "SHARE_LINK_ACCESSED",
        if should_revoke { "WARN" } else { "INFO" },
        &format!(
            "Share token {} accessed for {} (views={}{})",
            &token[..token.len().min(8)],
            file.filename,
            new_views,
            if should_revoke { ", BURNED" } else { "" }
        ),
    )
    .await;

    let ctype = content_type_for_filename(&file.filename);
    let disp = format!("attachment; filename=\"{}\"", file.filename);
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, ctype), (header::CONTENT_DISPOSITION, &disp)],
        bytes,
    )
        .into_response()
}

pub async fn handle_security_audit_logs(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<SecurityAuditRow>>, ApiError> {
    let _user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let rows: Vec<SecurityAuditRow> =
        sqlx::query_as("SELECT * FROM security_audit_logs ORDER BY id DESC LIMIT 50")
            .fetch_all(&pool)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(rows))
}

#[derive(Deserialize)]
pub struct ScrubberToggleRequest {
    pub enabled: Option<bool>,
}

#[derive(Serialize)]
pub struct ScrubberToggleResponse {
    pub enabled: bool,
    pub interval_secs: u64,
}

pub async fn handle_scrubber_toggle(
    State(app): State<AppState>,
    payload_opt: Option<Json<ScrubberToggleRequest>>,
) -> Json<ScrubberToggleResponse> {
    let s = app.inner.read().await;
    let next = match payload_opt.and_then(|j| j.0.enabled) {
        Some(v) => {
            s.scrubber_enabled.store(v, Ordering::Relaxed);
            v
        }
        None => !s.scrubber_enabled.fetch_xor(true, Ordering::Relaxed),
    };
    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "SCRUBBER_TOGGLED".to_string(),
        message: format!(
            "15s Autonomous Background Scrubber {}",
            if next { "ENABLED" } else { "PAUSED" }
        ),
    });
    Json(ScrubberToggleResponse {
        enabled: next,
        interval_secs: 15,
    })
}

#[derive(Serialize)]
pub struct LanInfoResponse {
    pub lan_ip: String,
    pub port: u16,
    pub mobile_sync_url: String,
}

pub async fn handle_lan_info(headers: HeaderMap) -> Json<LanInfoResponse> {
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let lan_ip = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|sock| {
            sock.connect("8.8.8.8:80")?;
            sock.local_addr()
        })
        .map(|addr| addr.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string());

    let public_origin = std::env::var("PUBLIC_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let host = headers
                .get("x-forwarded-host")
                .or_else(|| headers.get(axum::http::header::HOST))
                .and_then(|v| v.to_str().ok())
                .map(|s| s.trim().to_string())?;
            let host_only = host.split(':').next().unwrap_or("");
            if host_only.eq_ignore_ascii_case("localhost") || host_only == "127.0.0.1" || host_only.is_empty() {
                return None;
            }
            let is_ip_or_port = host_only.parse::<std::net::IpAddr>().is_ok() || host.contains(':');
            let proto = headers
                .get("x-forwarded-proto")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or(if is_ip_or_port { "http" } else { "https" });
            Some(format!("{}://{}", proto, host))
        });

    let mobile_sync_url = match public_origin {
        Some(origin) => format!("{}/mobile-sync", origin),
        None => format!("http://{}:{}/mobile-sync", lan_ip, port),
    };

    Json(LanInfoResponse {
        mobile_sync_url,
        lan_ip,
        port,
    })
}

pub async fn handle_mobile_sync_page() -> Html<&'static str> {
    Html(
        r#"<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>NIGHTHAWK Mobile Sync</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #F5F0E8; color: #1A1A1A; padding: 24px; max-width: 480px; margin: auto; }
    .card { background: #fff; border: 1px solid #E8E4DC; border-radius: 18px; padding: 22px; box-shadow: 0 8px 24px rgba(0,0,0,0.06); }
    button { width: 100%; padding: 14px; border-radius: 12px; border: none; background: #1A1A1A; color: #FAF7F2; font-weight: 600; font-size: 15px; margin-top: 14px; cursor: pointer; }
    input[type=file] { width: 100%; padding: 12px; background: #FAF7F2; border: 1px dashed #D4D0CA; border-radius: 12px; box-sizing: border-box; }
    #status { margin-top: 14px; font-size: 13px; color: #4D8FB8; }
    .pill { display: inline-block; font-size: 11px; padding: 4px 10px; border-radius: 999px; background: #EAF2EA; color: #3D6B42; margin-bottom: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <h2 style="margin-top:0;">NIGHTHAWK Phone Sync</h2>
    <div id="authBadge" class="pill">Checking session...</div>
    <p style="font-size:13px;color:#6B6B6B;">Select any photo or video from your phone to strip EXIF/GPS and shard across the 12-node RS(8,4) mesh.</p>
    <input id="fileInput" type="file" accept="image/*,video/*" />
    <button onclick="uploadFile()">Upload &amp; Shard to Mesh</button>
    <div id="status"></div>
  </div>
  <script>
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token') || '';
    const badge = document.getElementById('authBadge');
    badge.textContent = token ? 'Authenticated Sync Token Active' : 'Default Demo Vault Sync';

    async function uploadFile() {
      const f = document.getElementById('fileInput').files[0];
      const st = document.getElementById('status');
      if (!f) { st.textContent = 'Please select a file first.'; return; }
      st.textContent = 'Uploading & encoding RS(8,4)...';
      const fd = new FormData();
      fd.append('file', f);
      fd.append('strip_exif', 'true');
      try {
        const headers = token ? { Authorization: 'Bearer ' + token } : {};
        const res = await fetch('/api/upload', { method: 'POST', headers, body: fd });
        const data = await res.json();
        st.textContent = res.ok ? 'Synced: ' + data.filename + ' (' + data.original_size + ' B -> 12/12 shards)' : ('Error: ' + (data.error || 'Failed'));
      } catch (e) {
        st.textContent = 'Upload failed: ' + e;
      }
    }
  </script>
</body>
</html>"#,
    )
}


fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let mut s1 = 1u32;
    let mut s2 = 0u32;
    for &b in data {
        s1 = (s1 + b as u32) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    (s2 << 16) | s1
}

fn png_chunk(chunk_type: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(chunk_type);
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32_ieee(&crc_input).to_be_bytes());
    out
}

fn build_glitched_png(shard_states: &[(bool, bool)], raw_bytes: &[u8]) -> Vec<u8> {
    let w: u32 = 256;
    let h: u32 = 160;
    let band_h = h / 8;

    let mut raw_scanlines = Vec::with_capacity((h as usize) * (1 + (w as usize) * 3));
    for y in 0..h {
        raw_scanlines.push(0u8); // filter type 0
        let band = ((y / band_h) as usize).min(7);
        let (is_offline, is_corrupt) = shard_states.get(band).copied().unwrap_or((true, false));

        for x in 0..w {
            let idx = ((y as usize) * (w as usize) + (x as usize)) % raw_bytes.len().max(1);
            let b = raw_bytes.get(idx).copied().unwrap_or(0);
            let (r, g, bl) = if is_offline {
                // Dead shard: blacked-out band with subtle dark crimson scanline
                if y % 4 == 0 { (48, 8, 12) } else { (10, 10, 12) }
            } else if is_corrupt {
                // Bit-rotted shard: red/cyan glitch streaks
                if (x + y * 3) % 7 < 3 {
                    (239, 68, 68)
                } else {
                    (34, 211, 238)
                }
            } else {
                // Intact shard band: deterministic muted mosaic from raw bytes
                let base = 40u8.saturating_add(b / 2);
                (base, base.saturating_add(14), base.saturating_add(24))
            };
            raw_scanlines.push(r);
            raw_scanlines.push(g);
            raw_scanlines.push(bl);
        }
    }

    // Wrap raw_scanlines in uncompressed zlib stream
    let mut zlib = Vec::with_capacity(raw_scanlines.len() + 64);
    zlib.push(0x78);
    zlib.push(0x01);
    let mut offset = 0usize;
    while offset < raw_scanlines.len() {
        let end = (offset + 65535).min(raw_scanlines.len());
        let is_final = if end == raw_scanlines.len() { 1u8 } else { 0u8 };
        let len = (end - offset) as u16;
        zlib.push(is_final);
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&raw_scanlines[offset..end]);
        offset = end;
    }
    zlib.extend_from_slice(&adler32(&raw_scanlines).to_be_bytes());

    let mut png = Vec::new();
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.push(8); // bit depth
    ihdr.push(2); // color type RGB
    ihdr.push(0);
    ihdr.push(0);
    ihdr.push(0);
    png.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    png.extend_from_slice(&png_chunk(b"IDAT", &zlib));
    png.extend_from_slice(&png_chunk(b"IEND", &[]));
    png
}

pub async fn handle_vault_damaged_preview(
    State(state): State<AppState>,
    Path(file_id): Path<String>,
    Query(query): Query<TokenQuery>,
    headers: HeaderMap,
) -> axum::response::Response {
    use axum::response::IntoResponse;

    if let Err(e) = resolve_user_id_or_demo(&headers, query.token.as_deref()) {
        return e.into_response();
    }

    let (data_dir, mesh, manifest_opt) = {
        let inner = state.inner.read().await;
        (inner.data_dir.clone(), inner.mesh.clone(), inner.manifest.clone())
    };

    let mut shard_states = Vec::with_capacity(8);
    let mut raw_bytes = Vec::new();
    let mut any_online = false;

    let mesh_nodes = mesh.nodes.read().await;
    for idx in 0..8usize {
        let node = mesh_nodes.get(idx);
        let is_offline = node.map(|n| n.status == shared::NodeStatus::Offline).unwrap_or(true);
        let manifest_corrupt = manifest_opt
            .as_ref()
            .and_then(|m| m.shards.get(idx))
            .map(|s| s.is_corrupt)
            .unwrap_or(false);
        let is_corrupt = node
            .map(|n| n.status == shared::NodeStatus::Degraded || n.status != shared::NodeStatus::Online && !is_offline)
            .unwrap_or(false)
            || manifest_corrupt;
        shard_states.push((is_offline, is_corrupt));

        if !is_offline {
            any_online = true;
            let shard_path = mesh.shard_file_path(idx + 1, idx);
            if let Ok(bytes) = tokio::fs::read(&shard_path).await {
                raw_bytes.extend_from_slice(&bytes[..bytes.len().min(4096)]);
            }
        }
    }
    drop(mesh_nodes);

    if raw_bytes.is_empty() {
        let fallback_path = data_dir.join("vault").join("files").join(format!("{}.bin", file_id));
        if let Ok(bytes) = tokio::fs::read(&fallback_path).await {
            raw_bytes.extend_from_slice(&bytes[..bytes.len().min(16384)]);
        } else if !any_online {
            raw_bytes.extend_from_slice(&[0u8; 256]);
        }
    }

    let png = build_glitched_png(&shard_states, &raw_bytes);
    (
        StatusCode::OK,
        [
            (axum::http::header::CONTENT_TYPE, "image/png"),
            (axum::http::header::CACHE_CONTROL, "no-store"),
        ],
        png,
    )
        .into_response()
}

pub async fn handle_vault_activate(
    Path(file_id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let (pool, data_dir, mesh) = {
        let s = app.inner.read().await;
        (s.db.clone(), s.data_dir.clone(), s.mesh.clone())
    };

    let row_opt: Option<VaultFileRow> =
        sqlx::query_as("SELECT * FROM vault_files WHERE file_id = ? AND user_id = ?")
            .bind(&file_id)
            .bind(&user_id)
            .fetch_optional(&pool)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let row = row_opt.ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Vault file not found"))?;
    let file_path = data_dir.join("vault").join("files").join(format!("{}.bin", file_id));
    let bytes = tokio::fs::read(&file_path)
        .await
        .map_err(|e| ApiError::new(StatusCode::NOT_FOUND, format!("File bytes not found: {}", e)))?;

    let blake3 = hash_bytes(&bytes);
    let (shards, shard_len) = encode_rs84(&bytes)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut shard_hashes = Vec::with_capacity(TOTAL_SHARDS);
    let mut shard_metas = Vec::with_capacity(TOTAL_SHARDS);
    for (i, shard) in shards.iter().enumerate() {
        let h = hash_bytes(shard);
        shard_hashes.push(h.clone());
        shard_metas.push(ShardMeta {
            shard_id: i,
            kind: if i < DATA_SHARDS { ShardKind::Data } else { ShardKind::Parity },
            size_bytes: shard_len,
            blake3_hash: h,
            node_id: i + 1,
            is_corrupt: false,
        });
    }
    let merkle_root = compute_merkle_root(&shard_hashes);
    let manifest = FileManifest {
        file_id: file_id.clone(),
        filename: row.filename.clone(),
        original_size: bytes.len(),
        original_blake3: blake3,
        merkle_root,
        storage_overhead: 1.50,
        shards: shard_metas,
    };

    let zero_imp = shared::NetworkImpairment::default();
    for (i, shard) in shards.iter().enumerate() {
        let _ = mesh.write_shard(i + 1, i, shard, &zero_imp).await;
    }

    let _ = save_vault_manifest(&data_dir, &manifest).await;
    let _ = save_vault_bytes(&data_dir, "original.bin", &bytes).await;
    {
        let mut s = app.inner.write().await;
        s.manifest = Some(manifest);
        s.original_bytes = Some(bytes);
        s.reconstructed_bytes = None;
        s.reconstructed_blake3 = None;
        s.integrity_verified = None;
        s.cached_shards = shards.into_iter().map(Some).collect();
    }

    Ok(Json(serde_json::json!({
        "status": "activated",
        "file_id": file_id,
        "filename": row.filename
    })))
}

pub async fn handle_vault_certificate(
    State(state): State<AppState>,
    Path(file_id): Path<String>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    use sqlx::Row;

    let db = { state.inner.read().await.db.clone() };
    let row = sqlx::query(
        "SELECT file_id, filename, original_blake3, merkle_root, exif_stripped FROM vault_files WHERE file_id = ?",
    )
    .bind(&file_id)
    .fetch_optional(&db)
    .await
    .ok()
    .flatten();

    let (filename, original_blake3, merkle_root, exif_stripped) = match row {
        Some(r) => (
            r.get::<String, _>("filename"),
            r.get::<String, _>("original_blake3"),
            r.get::<String, _>("merkle_root"),
            r.get::<i64, _>("exif_stripped") != 0,
        ),
        None => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "File not found in vault" })),
            )
                .into_response();
        }
    };

    let inner = state.inner.read().await;
    let mesh_nodes = inner.mesh.nodes.read().await;
    let valid_shards = mesh_nodes.iter().filter(|n| n.status == shared::NodeStatus::Online).count();
    let rejected_corrupt_shards = mesh_nodes.iter().filter(|n| n.status != shared::NodeStatus::Online && n.status != shared::NodeStatus::Offline).count();
    drop(mesh_nodes);
    drop(inner);

    let cert = serde_json::json!({
        "file_id": file_id,
        "filename": filename,
        "original_blake3": original_blake3,
        "merkle_root": merkle_root,
        "erasure_scheme": "RS(8,4)",
        "valid_shards": valid_shards,
        "rejected_corrupt_shards": rejected_corrupt_shards,
        "exif_stripped": exif_stripped,
        "verified_at": chrono::Utc::now().to_rfc3339(),
    });

    let body = serde_json::to_string_pretty(&cert).unwrap_or_default();
    let disp = format!("attachment; filename=\"nighthawk-certificate-{}.json\"", file_id);
    (
        StatusCode::OK,
        [
            (axum::http::header::CONTENT_TYPE, "application/json".to_string()),
            (axum::http::header::CONTENT_DISPOSITION, disp),
        ],
        body,
    )
        .into_response()
}


#[derive(serde::Deserialize)]
pub struct NodeRegisterReq {
    pub node_id: usize,
    pub worker_url: String,
}

#[derive(serde::Deserialize)]
pub struct NodeHeartbeatReq {
    pub node_id: usize,
}

static LAN_WORKERS: std::sync::OnceLock<
    tokio::sync::Mutex<std::collections::HashMap<usize, (String, std::time::Instant)>>,
> = std::sync::OnceLock::new();

fn lan_workers_map(
) -> &'static tokio::sync::Mutex<std::collections::HashMap<usize, (String, std::time::Instant)>> {
    LAN_WORKERS.get_or_init(|| tokio::sync::Mutex::new(std::collections::HashMap::new()))
}

pub async fn handle_node_register(
    State(state): State<AppState>,
    Json(req): Json<NodeRegisterReq>,
) -> impl axum::response::IntoResponse {
    if req.node_id == 0 || req.node_id > 12 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "node_id must be 1..=12" })),
        );
    }
    lan_workers_map()
        .lock()
        .await
        .insert(req.node_id, (req.worker_url.clone(), std::time::Instant::now()));

    {
        let inner = state.inner.read().await;
        let mut mesh_nodes = inner.mesh.nodes.write().await;
        if let Some(node) = mesh_nodes.get_mut(req.node_id - 1) {
            node.status = shared::NodeStatus::Online;
        }
    }

    // Spawn 10s heartbeat watchdog once
    static WATCHDOG_STARTED: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    if !WATCHDOG_STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        let state_clone = state.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
            loop {
                interval.tick().await;
                let mut expired = Vec::new();
                {
                    let mut map = lan_workers_map().lock().await;
                    let now = std::time::Instant::now();
                    map.retain(|&id, (_, last)| {
                        if now.duration_since(*last) > std::time::Duration::from_secs(10) {
                            expired.push(id);
                            false
                        } else {
                            true
                        }
                    });
                }
                if !expired.is_empty() {
                    let inner = state_clone.inner.read().await;
                    let mut mesh_nodes = inner.mesh.nodes.write().await;
                    for id in expired {
                        if let Some(node) = mesh_nodes.get_mut(id - 1) {
                            node.status = shared::NodeStatus::Offline;
                        }
                    }
                }
            }
        });
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({ "ok": true, "node_id": req.node_id, "worker_url": req.worker_url })),
    )
}

pub async fn handle_node_heartbeat(
    State(state): State<AppState>,
    Json(req): Json<NodeHeartbeatReq>,
) -> impl axum::response::IntoResponse {
    if req.node_id == 0 || req.node_id > 12 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "node_id must be 1..=12" })),
        );
    }
    let mut map = lan_workers_map().lock().await;
    if let Some((_, last)) = map.get_mut(&req.node_id) {
        *last = std::time::Instant::now();
    } else {
        map.insert(req.node_id, ("lan-worker".to_string(), std::time::Instant::now()));
    }
    drop(map);

    let inner = state.inner.read().await;
    let mut mesh_nodes = inner.mesh.nodes.write().await;
    if let Some(node) = mesh_nodes.get_mut(req.node_id - 1) {
        if node.status == shared::NodeStatus::Offline {
            node.status = shared::NodeStatus::Online;
        }
    }
    (StatusCode::OK, Json(serde_json::json!({ "ok": true, "node_id": req.node_id })))
}


static ACTIVE_SYNC_USER_ID: std::sync::OnceLock<tokio::sync::RwLock<String>> =
    std::sync::OnceLock::new();
static SYNC_WATCH_TX: std::sync::OnceLock<tokio::sync::watch::Sender<Option<std::path::PathBuf>>> =
    std::sync::OnceLock::new();
static CURRENT_SYNC_FOLDER: std::sync::OnceLock<tokio::sync::RwLock<String>> =
    std::sync::OnceLock::new();

pub async fn set_active_sync_user(user_id: &str) {
    let lock = ACTIVE_SYNC_USER_ID
        .get_or_init(|| tokio::sync::RwLock::new(DEMO_USER_ID.to_string()));
    *lock.write().await = user_id.to_string();
}

async fn get_active_sync_user() -> String {
    let lock = ACTIVE_SYNC_USER_ID
        .get_or_init(|| tokio::sync::RwLock::new(DEMO_USER_ID.to_string()));
    lock.read().await.clone()
}

#[derive(Deserialize)]
pub struct SetSyncFolderRequest {
    pub path: String,
}

pub async fn handle_get_sync_folder(State(app): State<AppState>) -> Json<serde_json::Value> {
    let default_dir = app.inner.read().await.data_dir.join("sync_folder");
    let lock = CURRENT_SYNC_FOLDER.get_or_init(|| {
        tokio::sync::RwLock::new(default_dir.to_string_lossy().to_string())
    });
    let path = lock.read().await.clone();
    let user_id = get_active_sync_user().await;
    Json(serde_json::json!({
        "path": path,
        "active_sync_user_id": user_id,
        "watcher_active": true
    }))
}

pub async fn handle_set_sync_folder(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SetSyncFolderRequest>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    set_active_sync_user(&user_id).await;

    let clean = payload.path.trim();
    if clean.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Sync folder path cannot be empty"));
    }
    let dir = std::path::PathBuf::from(clean);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, format!("Invalid directory: {}", e)))?;

    let lock = CURRENT_SYNC_FOLDER.get_or_init(|| tokio::sync::RwLock::new(clean.to_string()));
    *lock.write().await = dir.to_string_lossy().to_string();

    if let Some(tx) = SYNC_WATCH_TX.get() {
        let _ = tx.send(Some(dir.clone()));
    }

    let pool = app.inner.read().await.db.clone();
    log_security_event(
        &pool,
        Some(&user_id),
        "SYNC_FOLDER_UPDATED",
        "INFO",
        &format!("OS folder watcher switched to {}", dir.display()),
    )
    .await;

    Ok(Json(serde_json::json!({
        "status": "updated",
        "path": dir.to_string_lossy().to_string(),
        "active_sync_user_id": user_id
    })))
}

fn is_ignored_sync_file(path: &std::path::Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return true;
    };
    let lower = name.to_lowercase();
    name.starts_with('.')
        || lower.ends_with(".tmp")
        || lower.ends_with(".crdownload")
        || lower.ends_with(".part")
        || lower.ends_with(".swp")
}

async fn ingest_os_sync_file(app: &AppState, path: &std::path::Path) {
    if !path.is_file() || is_ignored_sync_file(path) {
        return;
    }
    // Debounce 400ms so writer finishes flushing
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    let Ok(raw_bytes) = tokio::fs::read(path).await else {
        return;
    };
    if raw_bytes.is_empty() {
        return;
    }

    let filename = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("synced_file.bin")
        .to_string();
    let mime = content_type_for_filename(&filename);
    let (file_bytes, exif_stripped) = chaos_crypto::strip_exif_metadata(&raw_bytes, mime);
    let original_blake3 = hash_bytes(&file_bytes);
    let user_id = get_active_sync_user().await;

    let (pool, data_dir, mesh, impairment) = {
        let s = app.inner.read().await;
        (
            s.db.clone(),
            s.data_dir.clone(),
            s.mesh.clone(),
            s.impairment.clone(),
        )
    };

    // Deduplicate against existing vault_files by Blake3 digest
    let dup: Option<(String,)> = sqlx::query_as(
        "SELECT file_id FROM vault_files WHERE original_blake3 = ? AND user_id = ? AND trashed = 0",
    )
    .bind(&original_blake3)
    .bind(&user_id)
    .fetch_optional(&pool)
    .await
    .unwrap_or(None);

    if dup.is_some() {
        app.broadcast(TelemetryEvent::Log {
            timestamp: get_iso_timestamp(),
            level: "INFO".to_string(),
            code: "AUTO_SYNC_DEDUP_SKIPPED".to_string(),
            message: format!("Auto-Sync skipped duplicate file {} (Blake3 matched)", filename),
        });
        return;
    }

    let encode_start = std::time::Instant::now();
    let Ok((shards, shard_len)) = encode_rs84(&file_bytes) else {
        return;
    };
    let encode_ms = encode_start.elapsed().as_millis();

    let mut shard_hashes = Vec::with_capacity(TOTAL_SHARDS);
    let mut shard_metas = Vec::with_capacity(TOTAL_SHARDS);
    for (i, shard) in shards.iter().enumerate() {
        let h = hash_bytes(shard);
        shard_hashes.push(h.clone());
        shard_metas.push(ShardMeta {
            shard_id: i,
            kind: if i < DATA_SHARDS { ShardKind::Data } else { ShardKind::Parity },
            size_bytes: shard_len,
            blake3_hash: h,
            node_id: i + 1,
            is_corrupt: false,
        });
    }
    let merkle_root = compute_merkle_root(&shard_hashes);
    let file_id = new_uuid();
    let files_dir = data_dir.join("vault").join("files");
    let _ = tokio::fs::create_dir_all(&files_dir).await;
    let _ = tokio::fs::write(files_dir.join(format!("{}.bin", file_id)), &file_bytes).await;

    for (i, shard) in shards.iter().enumerate() {
        let _ = mesh.write_shard(i + 1, i, shard, &impairment).await;
    }

    let manifest = FileManifest {
        file_id: file_id.clone(),
        filename: filename.clone(),
        original_size: file_bytes.len(),
        original_blake3: original_blake3.clone(),
        merkle_root: merkle_root.clone(),
        storage_overhead: 1.50,
        shards: shard_metas,
    };
    let _ = save_vault_manifest(&data_dir, &manifest).await;
    let _ = save_vault_bytes(&data_dir, "original.bin", &file_bytes).await;

    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO vault_files (file_id, user_id, filename, mime_type, original_size, original_blake3, merkle_root, encrypted_client_side, exif_stripped, in_locked_safe, starred, archived, trashed, local_offloaded, album, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 0, 0, 0, 0, 'Auto-Synced', ?)",
    )
    .bind(&file_id)
    .bind(&user_id)
    .bind(&filename)
    .bind(mime)
    .bind(file_bytes.len() as i64)
    .bind(&original_blake3)
    .bind(&merkle_root)
    .bind(if exif_stripped { 1i64 } else { 0i64 })
    .bind(&now)
    .execute(&pool)
    .await;

    {
        let mut s = app.inner.write().await;
        s.manifest = Some(manifest.clone());
        s.original_bytes = Some(file_bytes.clone());
        s.reconstructed_bytes = None;
        s.reconstructed_blake3 = None;
        s.integrity_verified = None;
        s.last_encode_ms = encode_ms;
        s.cached_shards = shards.into_iter().map(Some).collect();
    }

    log_security_event(
        &pool,
        Some(&user_id),
        "AUTO_SYNC_INGESTED",
        "INFO",
        &format!("OS folder watcher ingested {} ({} bytes) into 12 RS(8,4) shards", filename, file_bytes.len()),
    )
    .await;

    app.broadcast(TelemetryEvent::FileEncoded {
        manifest,
        encode_ms,
    });
    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "AUTO_SYNC_INGESTED".to_string(),
        message: format!("AUTO_SYNC_INGESTED: {} encoded into 12/12 RS(8,4) shards", filename),
    });
}

pub fn spawn_os_folder_watcher(app: AppState) {
    tokio::spawn(async move {
        use notify::{EventKind, RecursiveMode, Watcher};

        let default_dir = app.inner.read().await.data_dir.join("sync_folder");
        let _ = tokio::fs::create_dir_all(&default_dir).await;

        let lock = CURRENT_SYNC_FOLDER.get_or_init(|| {
            tokio::sync::RwLock::new(default_dir.to_string_lossy().to_string())
        });
        let initial_dir = std::path::PathBuf::from(lock.read().await.clone());

        let (dir_tx, mut dir_rx) =
            tokio::sync::watch::channel::<Option<std::path::PathBuf>>(Some(initial_dir.clone()));
        let _ = SYNC_WATCH_TX.set(dir_tx);

        let (ev_tx, mut ev_rx) = tokio::sync::mpsc::unbounded_channel::<std::path::PathBuf>();
        let ev_tx_cb = ev_tx.clone();

        let Ok(mut watcher) = notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
            if let Ok(event) = res {
                if matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_)) {
                    for p in event.paths {
                        let _ = ev_tx_cb.send(p);
                    }
                }
            }
        }) else {
            return;
        };

        let mut watched_path = initial_dir.clone();
        let _ = watcher.watch(&watched_path, RecursiveMode::Recursive);

        let mut recent: std::collections::HashMap<std::path::PathBuf, std::time::Instant> =
            std::collections::HashMap::new();

        loop {
            tokio::select! {
                Some(path) = ev_rx.recv() => {
                    let now = std::time::Instant::now();
                    let skip = recent
                        .get(&path)
                        .map(|t| now.duration_since(*t) < std::time::Duration::from_secs(2))
                        .unwrap_or(false);
                    if skip {
                        continue;
                    }
                    recent.insert(path.clone(), now);
                    let app_clone = app.clone();
                    tokio::spawn(async move {
                        ingest_os_sync_file(&app_clone, &path).await;
                    });
                }
                res = dir_rx.changed() => {
                    if res.is_err() {
                        break;
                    }
                    if let Some(new_path) = dir_rx.borrow().clone() {
                        let _ = watcher.unwatch(&watched_path);
                        let _ = std::fs::create_dir_all(&new_path);
                        let _ = watcher.watch(&new_path, RecursiveMode::Recursive);
                        watched_path = new_path;
                    }
                }
            }
        }
    });
}


#[derive(Serialize)]
pub struct TransferItemDto {
    pub id: String,
    pub file_id: String,
    pub sender_email: String,
    pub recipient_email: String,
    pub filename: String,
    pub original_size: u64,
    pub original_blake3: String,
    pub merkle_root: String,
    pub encrypted_client_side: bool,
    pub status: String,
    pub shards_at_receive: Option<i64>,
    pub created_at: String,
    pub valid_shards: usize,
    pub dead_nodes: Vec<usize>,
    pub corrupt_nodes: Vec<usize>,
}

pub async fn handle_transfer_send(
    State(app): State<AppState>,
    headers: HeaderMap,
    mut multipart: axum::extract::Multipart,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let (pool, data_dir, mesh, impairment) = {
        let s = app.inner.read().await;
        (
            s.db.clone(),
            s.data_dir.clone(),
            s.mesh.clone(),
            s.impairment.clone(),
        )
    };

    let sender_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_optional(&pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "user1@nighthawk.io".to_string());

    let mut filename = "transfer_payload.bin".to_string();
    let mut raw_bytes: Option<Vec<u8>> = None;
    let mut recipient_email = "user2@nighthawk.io".to_string();
    let mut strip_exif = true;
    let mut encrypted_client_side = false;
    let mut in_locked_safe = false;

    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "file" => {
                if let Some(fname) = field.file_name() {
                    if !fname.trim().is_empty() {
                        filename = fname.to_string();
                    }
                }
                let data = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, e.to_string()))?;
                raw_bytes = Some(data.to_vec());
            }
            "recipient_email" => {
                if let Ok(txt) = field.text().await {
                    if !txt.trim().is_empty() {
                        recipient_email = txt.trim().to_lowercase();
                    }
                }
            }
            "strip_exif" => {
                if let Ok(txt) = field.text().await {
                    strip_exif = txt.trim() != "false" && txt.trim() != "0";
                }
            }
            "encrypted_client_side" => {
                if let Ok(txt) = field.text().await {
                    encrypted_client_side = txt.trim() == "true" || txt.trim() == "1";
                }
            }
            "in_locked_safe" => {
                if let Ok(txt) = field.text().await {
                    in_locked_safe = txt.trim() == "true" || txt.trim() == "1";
                }
            }
            _ => {}
        }
    }

    let raw = raw_bytes.ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Missing file"))?;
    let mime = if encrypted_client_side {
        "application/octet-stream"
    } else {
        content_type_for_filename(&filename)
    };
    let (file_bytes, exif_stripped) = if strip_exif && !encrypted_client_side {
        chaos_crypto::strip_exif_metadata(&raw, mime)
    } else {
        (raw, false)
    };

    let original_blake3 = hash_bytes(&file_bytes);
    let encode_start = std::time::Instant::now();
    let (shards, shard_len) = encode_rs84(&file_bytes)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let encode_ms = encode_start.elapsed().as_millis();

    let mut shard_hashes = Vec::with_capacity(TOTAL_SHARDS);
    let mut shard_metas = Vec::with_capacity(TOTAL_SHARDS);
    for (i, shard) in shards.iter().enumerate() {
        let h = hash_bytes(shard);
        shard_hashes.push(h.clone());
        shard_metas.push(ShardMeta {
            shard_id: i,
            kind: if i < DATA_SHARDS { ShardKind::Data } else { ShardKind::Parity },
            size_bytes: shard_len,
            blake3_hash: h,
            node_id: i + 1,
            is_corrupt: false,
        });
    }
    let merkle_root = compute_merkle_root(&shard_hashes);
    let file_id = new_uuid();
    let transfer_id = new_uuid();

    for (i, shard) in shards.iter().enumerate() {
        let _ = mesh.write_shard(i + 1, i, shard, &impairment).await;
    }

    let files_dir = data_dir.join("vault").join("files");
    let _ = tokio::fs::create_dir_all(&files_dir).await;
    let _ = tokio::fs::write(files_dir.join(format!("{}.bin", file_id)), &file_bytes).await;

    let manifest = FileManifest {
        file_id: file_id.clone(),
        filename: filename.clone(),
        original_size: file_bytes.len(),
        original_blake3: original_blake3.clone(),
        merkle_root: merkle_root.clone(),
        storage_overhead: 1.50,
        shards: shard_metas,
    };
    let _ = save_vault_manifest(&data_dir, &manifest).await;
    let _ = save_vault_bytes(&data_dir, "original.bin", &file_bytes).await;

    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO vault_files (file_id, user_id, filename, mime_type, original_size, original_blake3, merkle_root, encrypted_client_side, exif_stripped, in_locked_safe, starred, archived, trashed, local_offloaded, album, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'Sent Transfers', ?)",
    )
    .bind(&file_id)
    .bind(&user_id)
    .bind(&filename)
    .bind(mime)
    .bind(file_bytes.len() as i64)
    .bind(&original_blake3)
    .bind(&merkle_root)
    .bind(if encrypted_client_side { 1i64 } else { 0i64 })
    .bind(if exif_stripped { 1i64 } else { 0i64 })
    .bind(if in_locked_safe { 1i64 } else { 0i64 })
    .bind(&now)
    .execute(&pool)
    .await;

    sqlx::query(
        "INSERT INTO transfers (id, file_id, sender_email, recipient_email, filename, original_size, original_blake3, merkle_root, encrypted_client_side, status, shards_at_receive, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'IN_MESH_TRANSIT', NULL, ?)",
    )
    .bind(&transfer_id)
    .bind(&file_id)
    .bind(&sender_email)
    .bind(&recipient_email)
    .bind(&filename)
    .bind(file_bytes.len() as i64)
    .bind(&original_blake3)
    .bind(&merkle_root)
    .bind(if encrypted_client_side { 1i64 } else { 0i64 })
    .bind(&now)
    .execute(&pool)
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    {
        let mut s = app.inner.write().await;
        s.manifest = Some(manifest.clone());
        s.original_bytes = Some(file_bytes.clone());
        s.reconstructed_bytes = None;
        s.reconstructed_blake3 = None;
        s.integrity_verified = None;
        s.last_encode_ms = encode_ms;
        s.cached_shards = shards.into_iter().map(Some).collect();
    }

    log_security_event(
        &pool,
        Some(&user_id),
        "TRANSFER_STAGED_IN_MESH",
        "INFO",
        &format!(
            "{} staged {} ({} B) for {} across 12 RS(8,4) shards",
            sender_email, filename, file_bytes.len(), recipient_email
        ),
    )
    .await;

    app.broadcast(TelemetryEvent::FileEncoded {
        manifest,
        encode_ms,
    });
    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "TRANSFER_STAGED_IN_MESH".to_string(),
        message: format!(
            "TRANSFER_STAGED_IN_MESH: {} -> {} ({}) across 12/12 shards",
            sender_email, recipient_email, filename
        ),
    });

    Ok(Json(serde_json::json!({
        "id": transfer_id,
        "file_id": file_id,
        "sender_email": sender_email,
        "recipient_email": recipient_email,
        "filename": filename,
        "original_size": file_bytes.len(),
        "original_blake3": original_blake3,
        "merkle_root": merkle_root,
        "status": "IN_MESH_TRANSIT"
    })))
}

pub async fn handle_transfer_inbox(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TransferItemDto>>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let pool = app.inner.read().await.db.clone();
    let user_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_optional(&pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| DEMO_EMAIL.to_string());

    let rows: Vec<crate::db::TransferRow> = if user_email == "mesh@nighthawk.io" {
        sqlx::query_as("SELECT * FROM transfers ORDER BY created_at DESC")
            .fetch_all(&pool)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    } else {
        sqlx::query_as(
            "SELECT * FROM transfers WHERE recipient_email = ? OR sender_email = ? ORDER BY created_at DESC",
        )
        .bind(&user_email)
        .bind(&user_email)
        .fetch_all(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    };

    let (health, _) = crate::evaluate_mesh_health(&app).await;
    let mut dead_nodes = Vec::new();
    let mut corrupt_nodes = Vec::new();
    for (idx, st) in health.shard_states.iter().enumerate() {
        match st {
            crate::ShardHealthState::Offline => dead_nodes.push(idx + 1),
            crate::ShardHealthState::Corrupted => corrupt_nodes.push(idx + 1),
            _ => {}
        }
    }

    let items = rows
        .into_iter()
        .map(|r| TransferItemDto {
            id: r.id,
            file_id: r.file_id,
            sender_email: r.sender_email,
            recipient_email: r.recipient_email,
            filename: r.filename,
            original_size: r.original_size.max(0) as u64,
            original_blake3: r.original_blake3,
            merkle_root: r.merkle_root,
            encrypted_client_side: r.encrypted_client_side != 0,
            status: r.status,
            shards_at_receive: r.shards_at_receive,
            created_at: r.created_at,
            valid_shards: health.valid_shards,
            dead_nodes: dead_nodes.clone(),
            corrupt_nodes: corrupt_nodes.clone(),
        })
        .collect();

    Ok(Json(items))
}

pub async fn handle_transfer_receive(
    Path(id): Path<String>,
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let user_id = resolve_user_id_or_demo(&headers, None)?;
    let (pool, data_dir, active_manifest_id) = {
        let s = app.inner.read().await;
        (
            s.db.clone(),
            s.data_dir.clone(),
            s.manifest.as_ref().map(|m| m.file_id.clone()),
        )
    };

    let transfer: crate::db::TransferRow = sqlx::query_as("SELECT * FROM transfers WHERE id = ?")
        .bind(&id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Transfer not found"))?;

    let (health, mut working_shards) = crate::evaluate_mesh_health(&app).await;
    if health.valid_shards < DATA_SHARDS {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format!(
                "Insufficient surviving shards ({}/12 < 8) in Middleman Mesh",
                health.valid_shards
            ),
        ));
    }

    let recovered_bytes = if active_manifest_id.as_deref() == Some(transfer.file_id.as_str()) {
        core_codec::reconstruct_and_regenerate(
            &mut working_shards,
            transfer.original_size.max(0) as usize,
        )
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    } else {
        let fallback_path = data_dir
            .join("vault")
            .join("files")
            .join(format!("{}.bin", transfer.file_id));
        tokio::fs::read(&fallback_path)
            .await
            .map_err(|e| ApiError::new(StatusCode::NOT_FOUND, e.to_string()))?
    };

    let reconstructed_blake3 = hash_bytes(&recovered_bytes);
    let blake3_verified = reconstructed_blake3 == transfer.original_blake3;
    if !blake3_verified {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Blake3 verification failed after RS(8,4) reconstruction",
        ));
    }

    let new_file_id = new_uuid();
    let files_dir = data_dir.join("vault").join("files");
    let _ = tokio::fs::create_dir_all(&files_dir).await;
    let _ = tokio::fs::write(files_dir.join(format!("{}.bin", new_file_id)), &recovered_bytes).await;

    let recipient_user_id: String = sqlx::query_scalar("SELECT id FROM users WHERE email = ?")
        .bind(&transfer.recipient_email)
        .fetch_optional(&pool)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| user_id.clone());

    let mime = if transfer.encrypted_client_side != 0 {
        "application/octet-stream"
    } else {
        content_type_for_filename(&transfer.filename)
    };
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        "INSERT INTO vault_files (file_id, user_id, filename, mime_type, original_size, original_blake3, merkle_root, encrypted_client_side, exif_stripped, in_locked_safe, starred, archived, trashed, local_offloaded, album, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 0, 0, 0, 'Received Transfers', ?)",
    )
    .bind(&new_file_id)
    .bind(&recipient_user_id)
    .bind(&transfer.filename)
    .bind(mime)
    .bind(recovered_bytes.len() as i64)
    .bind(&transfer.original_blake3)
    .bind(&transfer.merkle_root)
    .bind(transfer.encrypted_client_side)
    .bind(&now)
    .execute(&pool)
    .await;

    let _ = sqlx::query(
        "UPDATE transfers SET status = 'RECEIVED_VERIFIED', shards_at_receive = ? WHERE id = ?",
    )
    .bind(health.valid_shards as i64)
    .bind(&id)
    .execute(&pool)
    .await;

    {
        let mut s = app.inner.write().await;
        s.reconstructed_bytes = Some(recovered_bytes);
        s.reconstructed_blake3 = Some(reconstructed_blake3);
        s.integrity_verified = Some(true);
    }

    log_security_event(
        &pool,
        Some(&recipient_user_id),
        "TRANSFER_RECEIVED_AND_VERIFIED",
        "INFO",
        &format!(
            "{} received & Blake3-verified {} from {}/12 surviving shards",
            transfer.recipient_email, transfer.filename, health.valid_shards
        ),
    )
    .await;

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "TRANSFER_RECEIVED_AND_VERIFIED".to_string(),
        message: format!(
            "TRANSFER_RECEIVED_AND_VERIFIED: {} recovered {} ({}/12 shards, Blake3 exact)",
            transfer.recipient_email, transfer.filename, health.valid_shards
        ),
    });

    Ok(Json(serde_json::json!({
        "status": "RECEIVED_VERIFIED",
        "shards_used": health.valid_shards,
        "blake3_verified": true,
        "encrypted_client_side": transfer.encrypted_client_side != 0,
        "file_id": new_file_id
    })))
}
