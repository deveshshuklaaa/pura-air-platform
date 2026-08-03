#include "wifi_manager.h"

#include <WiFi.h>
#include <WiFiManager.h>

WiFiManager wm;

void initWiFi()
{
    Serial.println("Trying WiFi...");

    wm.setConfigPortalTimeout(30);

    if (wm.autoConnect("PURA_AIR_SETUP"))
    {
        Serial.println("WiFi Connected");
    }
    else
    {
        Serial.println("Running Offline");
    }
}

bool isWiFiConnected()
{
    return WiFi.status() == WL_CONNECTED;
}