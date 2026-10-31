#include <WiFi.h>
#include <Arduino.h>

#include "config.h"
#include "structs.h"

#include "device_id.h"
#include "wifi_manager.h"
#include "cloud_client.h"
#include "sensors.h"

#include "aqi.h"
#include "processing.h"
#include "uart_manager.h"

unsigned long lastSensorRead = 0;
unsigned long lastFirebaseUpload = 0;
unsigned long lastUARTTransmit = 0;
unsigned long lastHeartbeat = 0;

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


// Start Firebase once, the first time WiFi is available.
// Before this fix it only started if WiFi was up during boot.
void startFirebaseIfReady()
{
    if (deviceState.firebaseConnected || !isWiFiConnected())
        return;

    Serial.println("WiFi up, starting Firebase...");
    initFirebase();
    deviceState.firebaseConnected = true;
}

// --------------------------------------------------
// USB serial commands (type in the Serial Monitor, 115200, "Newline")
//
//   CAL_CO2        calibrate the SCD40 to 420 ppm (fresh outdoor air)
//   CAL_CO2 <ppm>  calibrate to a different reference value
//
// Put the device in fresh air (open window / outdoors) for at least
// 3 minutes first. The sensor stores the result, so do it once.
// --------------------------------------------------
void handleUSBCommands()
{
    static String cmd;

    while (Serial.available())
    {
        char c = Serial.read();

        if (c != '\n' && c != '\r')
        {
            if (cmd.length() < 40)
                cmd += c;
            continue;
        }

        cmd.trim();
        if (cmd.length() == 0)
            continue;

        if (cmd.startsWith("CAL_CO2"))
        {
            uint16_t ppm = 420;
            if (cmd.length() > 7)
                ppm = cmd.substring(7).toInt();

            if (ppm < 300 || ppm > 2000)
            {
                Serial.println("CAL_CO2: reference must be 300-2000 ppm");
            }
            else if (millis() < 180000UL)
            {
                Serial.println("CAL_CO2: sensor must run 3 minutes first, try again later");
            }
            else
            {
                Serial.print("CAL_CO2: calibrating to ");
                Serial.print(ppm);
                Serial.println(" ppm...");

                float correction;
                if (calibrateCO2(ppm, correction))
                {
                    resetCO2Smoothing();
                    Serial.print("CAL_CO2: done, correction = ");
                    Serial.print(correction);
                    Serial.println(" ppm (saved in sensor)");
                }
                else
                {
                    Serial.println("CAL_CO2: FAILED (sensor did not accept it)");
                }
            }
        }
        else
        {
            Serial.print("Unknown command: ");
            Serial.println(cmd);
        }

        cmd = "";
    }
}

void setup()
{
    Serial.begin(115200);
    delay(1000);
    printBanner();
    
    initSensors();
    initUART();
    initWiFi();

    deviceState.mode = MODE_SMART;
    deviceState.firebaseConnected = false;
    deviceState.wifiConnected = false;

    // Firebase starts here if WiFi is up, otherwise loop() starts it
    // as soon as WiFi connects.
    startFirebaseIfReady();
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

    wifiLoop();   // setup page + reconnects (see wifi_manager.cpp)

    if (isWiFiConnected())
    {
        startFirebaseIfReady();
        firebaseLoop();
    }

    handleUARTReceive();
    handleUSBCommands();

    if (currentMillis - lastSensorRead >= SENSOR_READ_INTERVAL)
    {
        lastSensorRead = currentMillis;

        readSensors();

        // Correction + smoothing + AQI (see processing.cpp)
        processReadings(currentMillis);

        deviceState.lastSensorRead = currentMillis;
    }

    if (currentMillis - lastFirebaseUpload >= FIREBASE_UPLOAD_INTERVAL)
    {
        lastFirebaseUpload = currentMillis;

        pushSensorData();
        uploadState();
        uploadStatus();
        // SMART mode: fan and mist follow the AI forecast
        if (deviceState.mode == MODE_SMART)
            readForecastOutputs();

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