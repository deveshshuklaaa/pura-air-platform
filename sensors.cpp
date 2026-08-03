#include "sensors.h"

#include <Arduino.h>
#include <Wire.h>
#include <HardwareSerial.h>
#include <SparkFun_SCD4x_Arduino_Library.h>

#include "config.h"

HardwareSerial pmsSerial(1);
SCD4x scd40;

float co2 = 0.0;
float temperature = 0.0;
float humidity = 0.0;

uint16_t pm1 = 0;
uint16_t pm25 = 0;
uint16_t pm10 = 0;

int mq135_raw = 0;

void initSensors()
{
    Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);

    if (!scd40.begin())
    {
        Serial.println("SCD40 initialization FAILED");
    }
    else
    {
        scd40.startPeriodicMeasurement();
        Serial.println("SCD40 initialized");
    }

    pmsSerial.begin(
        9600,
        SERIAL_8N1,
        PMS_RX_PIN,
        PMS_TX_PIN
    );

    Serial.println("PMS7003 initialized");
    pinMode(MQ135_PIN, INPUT);

    Serial.println("Waiting 30 seconds for PMS7003...");
    delay(30000);
}

void readSensors()
{
    //==================== SCD40 ====================

    if (scd40.readMeasurement())
    {
        co2 = scd40.getCO2();
        temperature = scd40.getTemperature();
        humidity = scd40.getHumidity();
    }

    Serial.print("CO2 : ");
    Serial.println(co2);

    Serial.print("Temp : ");
    Serial.println(temperature);

    Serial.print("Humidity : ");
    Serial.println(humidity);


    //==================== PMS7003 ====================

    while (pmsSerial.available() > 64)
    {
        pmsSerial.read();        // Discard stale bytes
    }

    while (pmsSerial.available() >= 32)
    {
        if (pmsSerial.read() != 0x42)
            continue;

        if (pmsSerial.read() != 0x4D)
            continue;

        uint8_t frame[30];

        if (pmsSerial.readBytes(frame, 30) != 30)
            break;

        // Verify checksum
        uint16_t checksum = 0x42 + 0x4D;

        for (int i = 0; i < 28; i++)
            checksum += frame[i];

        uint16_t received =
            ((uint16_t)frame[28] << 8) | frame[29];

        if (checksum != received)
        {
            Serial.println("PMS checksum failed");
            continue;
        }

        pm1  = ((uint16_t)frame[10] << 8) | frame[11];
        pm25 = ((uint16_t)frame[12] << 8) | frame[13];
        pm10 = ((uint16_t)frame[14] << 8) | frame[15];
    }

    Serial.print("PM1 : ");
    Serial.println(pm1);

    Serial.print("PM2.5 : ");
    Serial.println(pm25);

    Serial.print("PM10 : ");
    Serial.println(pm10);

    //==================== MQ135 ====================

    mq135_raw = analogRead(MQ135_PIN);

    Serial.print("MQ135 : ");
    Serial.println(mq135_raw);

    Serial.println("------------------------------");
}