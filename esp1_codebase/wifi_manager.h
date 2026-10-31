#pragma once

void initWiFi();

// Keeps the WiFi setup page running and handles reconnects. Call every loop().
void wifiLoop();

bool isWiFiConnected();
