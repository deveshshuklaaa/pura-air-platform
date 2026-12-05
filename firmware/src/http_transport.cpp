#include "http_transport.h"
#include "publication_policy.h"
#if PURA_NETWORK_PUBLISH_ENABLED
#include "board_config.h"
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#endif

int EspHttpTransport::post(const std::string& id, const std::string& json) {
#if PURA_NETWORK_PUBLISH_ENABLED
  WiFiClient plain;
  WiFiClientSecure tls;
  HTTPClient http; // Destroy the HTTP wrapper before its referenced clients.
  if (PURA_API_TLS) { tls.setCACert(PURA_TLS_ROOT_CA); tls.setHandshakeTimeout(5); }
  WiFiClient& client = PURA_API_TLS ? static_cast<WiFiClient&>(tls) : plain;
  const String url = String(PURA_API_TLS ? "https://" : "http://") + PURA_API_HOST + ":" + String(PURA_API_PORT) + "/ingest/" + id.c_str();
  http.setConnectTimeout(5000); http.setTimeout(5000); http.setReuse(false);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  if (!http.begin(client, url)) return -1;
  http.addHeader("Content-Type", "application/json"); http.addHeader("X-Device-Key", PURA_INGEST_KEY);
  // Never print key, Wi-Fi password, raw payload or response body.
  const int result = http.POST(String(json.c_str()));
  http.end(); return result;
#else
  (void)id; (void)json;
  return -1; // No client construction, DNS, TLS or HTTP, even with credentials.
#endif
}
