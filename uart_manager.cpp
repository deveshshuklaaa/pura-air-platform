#include "uart_manager.h"
#include "config.h"
#include "cloud_client.h"

HardwareSerial esp2Serial(2);

void initUART()
{
    esp2Serial.begin(
        UART_BAUDRATE,
        SERIAL_8N1,
        ESP2_RX_PIN,
        ESP2_TX_PIN
    );
    Serial.println("UART Initialized");
}

static String modeToString(DeviceMode mode)
{
    switch (mode)
    {
    case MODE_IDEAL:
        return "IDEAL";
    case MODE_ECO:
        return "ECO";
    case MODE_POWER:
        return "POWER";
    case MODE_SMART:
        return "SMART";
    }
    return "SMART";
}

void sendSensorPacket(
    const SensorData &data,
    DeviceMode mode)
{
    String packet;
    packet += "{";
    packet += "\"aqi\":" + String(data.aqi) + ",";
    packet += "\"co2\":" + String(data.co2, 1) + ",";
    packet += "\"temp\":" + String(data.temperature, 1) + ",";
    packet += "\"hum\":" + String(data.humidity, 1) + ",";
    packet += "\"pm1\":" + String(data.pm1) + ",";
    packet += "\"pm25\":" + String(data.pm25) + ",";
    packet += "\"pm10\":" + String(data.pm10) + ",";
    packet += "\"mq\":" + String(data.mq135_raw) + ",";
    packet += "\"mode\":\"" + modeToString(mode) + "\"";
    packet += "}";
    esp2Serial.println(packet);
}
void sendModePacket(DeviceMode mode)
{
    esp2Serial.print("MODE:");
    esp2Serial.println(modeToString(mode));
}

void handleUARTReceive()
{
    static String rxBuffer;

    while (esp2Serial.available())
    {
        char c = esp2Serial.read();

        if (c == '\r')
            continue;

        if (c == '\n')
        {
            rxBuffer.trim();

            if (rxBuffer.startsWith("MODE:"))
            {
                String mode = rxBuffer.substring(5);

                if (mode == "IDEAL")
                    deviceState.mode = MODE_IDEAL;
                else if (mode == "ECO")
                    deviceState.mode = MODE_ECO;
                else if (mode == "POWER")
                    deviceState.mode = MODE_POWER;
                else if (mode == "SMART")
                    deviceState.mode = MODE_SMART;
                else
                {
                    rxBuffer = "";
                    return;
                }

                updateModeInFirebase(deviceState.mode);
            }

            rxBuffer = "";
        }
        else
        {
            rxBuffer += c;
        }
    }
}