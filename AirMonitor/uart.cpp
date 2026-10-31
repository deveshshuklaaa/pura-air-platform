#include <Arduino.h>

#include "uart.h"
#include "data.h"
#include "relays.h"

// =====================================
// UART2  (RX = GPIO16, TX = GPIO17)
// =====================================

#define ESP1_RX_PIN 16
#define ESP1_TX_PIN 17

HardwareSerial ESP1(2);

// =====================================
// Initialize UART
// =====================================

void initUART()
{
    ESP1.begin(115200, SERIAL_8N1, ESP1_RX_PIN, ESP1_TX_PIN);

    Serial.println("UART Initialized");
}

// =====================================
// Small JSON helpers
// =====================================
//
// ESP1 sends one flat JSON line, e.g.
// {"aqi":95,"co2":612.0,"temp":24.5,"hum":58.0,"pm1":10,"pm25":18,"pm10":25,"mq":1840,"mode":"SMART"}
// The format is fixed, so a simple key search is enough.

static bool jsonNumber(const String &json, const char *key, float &out)
{
    String pattern = String("\"") + key + "\":";
    int start = json.indexOf(pattern);
    if (start < 0)
        return false;

    out = json.substring(start + pattern.length()).toFloat();
    return true;
}

static bool jsonString(const String &json, const char *key, String &out)
{
    String pattern = String("\"") + key + "\":\"";
    int start = json.indexOf(pattern);
    if (start < 0)
        return false;

    start += pattern.length();
    int end = json.indexOf('"', start);
    if (end < 0)
        return false;

    out = json.substring(start, end);
    return true;
}

static bool isValidMode(const String &mode)
{
    return mode == "ECO" || mode == "POWER" || mode == "SMART";
}

static void parseSensorPacket(const String &json)
{
    float value;

    if (jsonNumber(json, "aqi", value))  AQI = (int)value;
    if (jsonNumber(json, "co2", value))  CO2 = value;
    if (jsonNumber(json, "temp", value)) Temperature = value;
    if (jsonNumber(json, "hum", value))  Humidity = value;
    if (jsonNumber(json, "pm1", value))  PM1 = (int)value;
    if (jsonNumber(json, "pm25", value)) PM25 = (int)value;
    if (jsonNumber(json, "pm10", value)) PM10 = (int)value;
    if (jsonNumber(json, "mq", value))   MQ135 = (int)value;

    String mode;
    if (jsonString(json, "mode", mode) && isValidMode(mode))
        DeviceMode = mode;

    updateAQIStatus();
}

// =====================================
// Receive Data
// =====================================

void handleUART()
{
    while (ESP1.available())
    {
        String message = ESP1.readStringUntil('\n');
        message.trim();   // ESP1 uses println, so drop the trailing '\r'

        if (message.length() == 0)
            continue;

        Serial.print("ESP1 -> ");
        Serial.println(message);

        if (message.startsWith("{"))
        {
            parseSensorPacket(message);
        }
        else if (message.startsWith("MODE:"))
        {
            String mode = message.substring(5);
            if (isValidMode(mode))
                DeviceMode = mode;
        }
        // Relay commands from ESP1 (decided from the mode / AI).
        // Applied here, not echoed back: ESP1 already knows the state.
        else if (message.startsWith("FAN:"))
        {
            if (message.substring(4).toInt() == 1) fanOn();
            else                                   fanOff();
        }
        else if (message.startsWith("MIST:"))
        {
            if (message.substring(5).toInt() == 1) mistOn();
            else                                   mistOff();
        }
        else if (message.startsWith("TANK:"))
        {
            TankLevel = message.substring(5).toInt();
        }
        else
        {
            continue;   // unknown line, ignore
        }

        ConnectedToESP1 = true;
        DataChanged = true;
    }
}

// =====================================
// Send Data
// =====================================

void sendModeToESP1(const String &mode)
{
    ESP1.print("MODE:");
    ESP1.println(mode);
}

void sendRelayStateToESP1()
{
    ESP1.print("FAN:");
    ESP1.println(FanState ? 1 : 0);

    ESP1.print("MIST:");
    ESP1.println(MistState ? 1 : 0);
}
