#include <WiFi.h>
#include <Arduino.h>

#include "config.h"
#include "structs.h"

#include "device_id.h"
#include "wifi_manager.h"
#include "cloud_client.h"
#include "sensors.h"

#include "aqi.h"
#include "uart_manager.h"

unsigned long lastSensorRead = 0;
unsigned long lastFirebaseUpload = 0;
unsigned long lastUARTTransmit = 0;
unsigned long lastHeartbeat = 0;
unsigned long lastWiFiRetry = 0;

void printBanner()
{
    Serial.println();
    Serial.println("========================================");
    Serial.println("        PURA AIR ESP1 FIRMWARE");
    Serial.println("========================================");

    Serial.print("Firmware : ");
    Serial.println(FIRMWARE_VERSION);

    Serial.print("Device    : ");
    Serial.println(DEVICE_ID);

    Serial.println();
}


void setup()
{
    Serial.begin(115200);
    delay(1000);
    printBanner();
    
    initSensors();
    initUART();
    initWiFi();
    if (isWiFiConnected())
    {
      initFirebase();
    }


    deviceState.mode = MODE_SMART;
    deviceState.firebaseConnected = false;
    deviceState.wifiConnected = false;
    deviceState.lastSensorRead = millis();
    deviceState.lastFirebaseUpload = millis();
    deviceState.lastUARTSend = millis();



    Serial.println();
    Serial.println("ESP1 Boot Complete");
    Serial.println();
}

void loop()
{
    unsigned long currentMillis = millis();

    deviceState.wifiConnected = isWiFiConnected();

    if (!isWiFiConnected())
    {
        if (currentMillis - lastWiFiRetry >= 30000)
        {
            lastWiFiRetry = currentMillis;
            WiFi.reconnect();
        }
    }

    if (isWiFiConnected())
    {
        firebaseLoop();
    }

    handleUARTReceive();

    if (currentMillis - lastSensorRead >= SENSOR_READ_INTERVAL)
    {
        lastSensorRead = currentMillis;

        readSensors();

        sensorData.co2 = co2;
        sensorData.temperature = temperature;
        sensorData.humidity = humidity;

        sensorData.pm1 = pm1;
        sensorData.pm25 = pm25;
        sensorData.pm10 = pm10;

        sensorData.mq135_raw = mq135_raw;

        sensorData.aqi = calculateAQI(
            sensorData.pm25,
            sensorData.pm10
        );

        deviceState.lastSensorRead = currentMillis;
    }

    if (currentMillis - lastFirebaseUpload >= FIREBASE_UPLOAD_INTERVAL)
    {
        lastFirebaseUpload = currentMillis;

        pushSensorData();
        uploadState();
        uploadStatus();

        deviceState.lastFirebaseUpload = currentMillis;
    }

    if (currentMillis - lastUARTTransmit >= UART_SEND_INTERVAL)
    {
        lastUARTTransmit = currentMillis;

        sendSensorPacket(
            sensorData,
            deviceState.mode
        );

        deviceState.lastUARTSend = currentMillis;
    }

    if (currentMillis - lastHeartbeat >= HEARTBEAT_INTERVAL)
    {
        lastHeartbeat = currentMillis;
        uploadHeartbeat();
    }
}