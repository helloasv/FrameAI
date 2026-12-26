//! Storefront transport only. No access to the providers, managed accounts or client state.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

const ORIGIN: &str = "https://ai.thelinkfx.com";
const LIMIT: usize = 16 * 1024;
const PRODUCTS: &[&str] = &[
    "chatgpt-plus",
    "chatgpt-pro-100",
    "chatgpt-pro-200",
    "chatgpt-pro-500",
    "chatgpt-go",
    "claude-pro",
    "claude-max",
    "claude-ultra",
    "google-plus",
    "google-pro",
    "google-ultra-5x",
    "google-ultra-20x",
    "codex-credits",
    "install",
    "setup",
];

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Inquiry {
    service: String,
    email: String,
    request_id: String,
    consent: bool,
    expected_price: Option<u32>,
}

impl Inquiry {
    fn valid(&self) -> bool {
        self.consent
            && PRODUCTS.contains(&self.service.as_str())
            && self
                .expected_price
                .is_none_or(|v| (1..=100_000).contains(&v))
            && self.email.is_ascii()
            && self.email.len() <= 254
            && !self
                .email
                .bytes()
                .any(|c| c.is_ascii_control() || c.is_ascii_whitespace())
            && self.email.split_once('@').is_some_and(|(user, host)| {
                !user.is_empty() && !host.contains('@') && host.contains('.')
            })
            && uuid::Uuid::parse_str(&self.request_id)
                .is_ok_and(|key| key.get_version_num() == 4 && key.to_string() == self.request_id)
    }
}

#[derive(Serialize)]
pub struct ShopReply {
    status: u16,
    body: Value,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusInquiry {
    order_id: String,
    email: String,
    action: StatusAction,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum StatusAction {
    Read,
    Support,
    Reported,
}

impl StatusInquiry {
    fn valid(&self) -> bool {
        self.email.is_ascii()
            && self.email.len() <= 254
            && !self
                .email
                .bytes()
                .any(|c| c.is_ascii_control() || c.is_ascii_whitespace())
            && self.email.split_once('@').is_some_and(|(user, host)| {
                !user.is_empty() && !host.contains('@') && host.contains('.')
            })
            && uuid::Uuid::parse_str(&self.order_id)
                .is_ok_and(|key| {
                    key.get_version_num() == 4
                        && key.get_variant() == uuid::Variant::RFC4122
                        && key.to_string() == self.order_id
                })
    }
}

enum ShopRequest {
    Catalog,
    Booking(Inquiry),
    Status(StatusInquiry),
}

async fn send(input: ShopRequest) -> Result<ShopReply, String> {
    let client = crate::proxy::http_client::no_redirect().map_err(|_| "offline")?;
    let request = match input {
        ShopRequest::Booking(data) => client
            .post(format!("{ORIGIN}/api/bookings"))
            .header(reqwest::header::ORIGIN, ORIGIN)
            .json(&data),
        ShopRequest::Status(data) => client
            .post(format!("{ORIGIN}/api/order-status"))
            .header(reqwest::header::ORIGIN, ORIGIN)
            .json(&data),
        ShopRequest::Catalog => client.get(format!("{ORIGIN}/api/catalog")),
    };
    let mut response = request
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "offline")?;
    let status = response.status().as_u16();
    if !(200..=299).contains(&status) {
        return Ok(ShopReply {
            status,
            body: Value::Null,
        });
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "offline")? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err("invalid_response".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(ShopReply {
        status,
        body: serde_json::from_slice(&bytes).map_err(|_| "invalid_response")?,
    })
}

#[tauri::command]
pub async fn frame_shop_catalog() -> Result<ShopReply, String> {
    send(ShopRequest::Catalog).await
}

#[tauri::command]
pub async fn frame_shop_request(order: Inquiry) -> Result<ShopReply, String> {
    if !order.valid() {
        return Ok(ShopReply {
            status: 400,
            body: Value::Null,
        });
    }
    send(ShopRequest::Booking(order)).await
}

#[tauri::command]
pub async fn frame_shop_status(input: StatusInquiry) -> Result<ShopReply, String> {
    if !input.valid() {
        return Ok(ShopReply {
            status: 400,
            body: Value::Null,
        });
    }
    send(ShopRequest::Status(input)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shop_status_only_accepts_order_email_and_known_action() {
        let raw = json!({
            "orderId":"50000000-1111-4123-8abc-000000000000",
            "email":"buyer@example.invalid", "action":"read"
        });
        for action in ["read", "support", "reported"] {
            let mut request = raw.clone();
            request["action"] = json!(action);
            let input = serde_json::from_value::<StatusInquiry>(request.clone()).unwrap();
            assert!(input.valid());
            assert_eq!(serde_json::to_value(input).unwrap(), request);
        }
        for (key, value) in [
            ("orderId", json!("50000000-1111-1123-8abc-000000000000")),
            ("orderId", json!("50000000-1111-4123-0abc-000000000000")),
            ("orderId", json!("50000000-1111-4123-8ABC-000000000000")),
            ("orderId", json!("invalid")),
            ("email", json!("not an email")),
            ("email", json!("buyer@example.invalid\n")),
            ("email", json!("buyer@@example.invalid")),
            ("email", json!("用戶@example.invalid")),
            ("email", json!(format!("{}@example.invalid", "a".repeat(254)))),
        ] {
            let mut request = raw.clone();
            request[key] = value;
            assert!(!serde_json::from_value::<StatusInquiry>(request).unwrap().valid());
        }
        for key in ["orderId", "email", "action"] {
            let mut request = raw.clone();
            request.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<StatusInquiry>(request).is_err());
        }
        for action in [json!("paid"), json!("READ"), json!(null), json!(true)] {
            let mut request = raw.clone();
            request["action"] = action;
            assert!(serde_json::from_value::<StatusInquiry>(request).is_err());
        }
        let mut extra = raw;
        extra["token"] = json!("not-allowed");
        assert!(serde_json::from_value::<StatusInquiry>(extra).is_err());
    }

    #[test]
    fn shop_only_sends_consented_contact_fields_to_catalogued_products() {
        let mut raw = json!({
            "service":"chatgpt-plus", "email":"buyer@example.invalid",
            "requestId":uuid::Uuid::new_v4().to_string(), "consent":true, "expectedPrice":null
        });
        let order = serde_json::from_value::<Inquiry>(raw.clone()).unwrap();
        assert!(order.valid());
        assert_eq!(serde_json::to_value(&order).unwrap(), raw);
        for (key, value) in [
            ("service", json!("unknown")),
            ("email", json!("not an email")),
            ("requestId", json!("invalid")),
            ("consent", json!(false)),
            ("expectedPrice", json!(0)),
            ("expectedPrice", json!(100_001)),
        ] {
            let mut bad = raw.clone();
            bad[key] = value;
            assert!(!serde_json::from_value::<Inquiry>(bad).unwrap().valid());
        }
        raw["extra"] = json!("unexpected");
        assert!(serde_json::from_value::<Inquiry>(raw).is_err());
    }
}
