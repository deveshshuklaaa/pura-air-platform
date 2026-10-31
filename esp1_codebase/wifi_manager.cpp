#include "wifi_manager.h"

#include <WiFi.h>
#include <WiFiManager.h>

// ==================================================
// WiFi setup page
// ==================================================
//
// If ESP1 has no WiFi it opens an access point called PURA_AIR_SETUP.
// Join it from a phone; the setup page pops up (or open 192.168.4.1),
// pick your network and enter the password. ESP1 saves it and connects.
//
// The page runs in the background (non-blocking), so sensors, UART and
// the display keep working while it is open. It stays open until WiFi
// connects; there is no time limit.

#define SETUP_AP_NAME        "PURA_AIR_SETUP"
#define SAVED_RETRY_MS       60000UL    // retry the saved network every 60 s
#define REOPEN_PORTAL_MS     120000UL   // WiFi lost this long -> reopen setup page

WiFiManager wm;

static bool portalOpen = false;
static unsigned long lastSavedRetry = 0;
static unsigned long wifiLostAt = 0;

static void openPortal()
{
    wm.startConfigPortal(SETUP_AP_NAME);
    portalOpen = true;
    lastSavedRetry = millis();

    Serial.println("WiFi setup page open: join '" SETUP_AP_NAME "' and go to 192.168.4.1");
}

void initWiFi()
{
    Serial.println("Trying WiFi...");

    WiFi.mode(WIFI_STA);

    wm.setConfigPortalBlocking(false);  // don't freeze the rest of the firmware
    wm.setConfigPortalTimeout(0);       // stay open until connected
    wm.setConnectTimeout(15);           // give up on the saved network after 15 s
    wm.setWiFiAutoReconnect(true);

    if (wm.autoConnect(SETUP_AP_NAME))
    {
        Serial.println("WiFi Connected");
    }
    else
    {
        // autoConnect has already started the setup page in the background
        portalOpen = true;
        lastSavedRetry = millis();
        Serial.println("Running Offline");
        Serial.println("WiFi setup page open: join '" SETUP_AP_NAME "' and go to 192.168.4.1");
    }
}

// Call every loop()
void wifiLoop()
{
    unsigned long now = millis();

    if (portalOpen)
    {
        wm.process();   // serve the setup page

        if (isWiFiConnected())
        {
            if (wm.getConfigPortalActive())
                wm.stopConfigPortal();

            portalOpen = false;
            wifiLostAt = 0;

            Serial.print("WiFi Connected: ");
            Serial.println(WiFi.SSID());
            return;
        }

        // Retry the saved network now and then, but never while a phone
        // is on the setup page (it would drop the phone's connection).
        if (wm.getWiFiIsSaved() &&
            WiFi.softAPgetStationNum() == 0 &&
            now - lastSavedRetry >= SAVED_RETRY_MS)
        {
            lastSavedRetry = now;
            Serial.println("Retrying saved WiFi...");
            WiFi.begin();
        }
        return;
    }

    // Portal closed: we were online. The ESP32 reconnects on its own;
    // if WiFi stays down for 2 minutes, reopen the setup page.
    if (isWiFiConnected())
    {
        wifiLostAt = 0;
        return;
    }

    if (wifiLostAt == 0)
    {
        wifiLostAt = now;
        Serial.println("WiFi lost, waiting for it to come back...");
    }
    else if (now - wifiLostAt >= REOPEN_PORTAL_MS)
    {
        wifiLostAt = 0;
        openPortal();
    }
}

bool isWiFiConnected()
{
    return WiFi.status() == WL_CONNECTED;
}
