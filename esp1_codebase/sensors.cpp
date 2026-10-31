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
uint16_t pm25_cf1 = 0;   // PM2.5 "CF=1" value, used by the correction formula

int mq135_raw = 0;

bool scdFresh = false;   // set when a new SCD40 / PMS7003 reading arrives,
bool pmsFresh = false;   // cleared by processReadings()

#define PMS_WARMUP_MS 30000UL
static unsigned long pmsReadyAt = 0;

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

    // The PMS7003 needs ~30 s for its fan to settle. Instead of freezing
    // the whole board, readSensors() ignores PM data until then.
    pmsReadyAt = millis() + PMS_WARMUP_MS;
    Serial.println("PMS7003 warming up (30 s), PM values will follow");
}

// SCD40 forced recalibration (Sensirion FRC).
// The sensor must have been running for 3+ minutes in air of a known
// CO2 level (fresh outdoor air ~ 420 ppm). The result is saved in the
// sensor, so this only needs doing once.
bool calibrateCO2(uint16_t referencePpm, float &correction)
{
    correction = 0;

    if (!scd40.stopPeriodicMeasurement())
        return false;

    bool ok = scd40.performForcedRecalibration(referencePpm, &correction);

    if (ok)
        scd40.persistSettings();

    scd40.startPeriodicMeasurement();
    return ok;
}

void readSensors()
{
    //==================== SCD40 ====================

    if (scd40.readMeasurement())
    {
        co2 = scd40.getCO2();
        temperature = scd40.getTemperature();
        humidity = scd40.getHumidity();
        scdFresh = true;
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

    if ((long)(millis() - pmsReadyAt) < 0)
    {
        // Still warming up: drop the data, keep PM values at 0
        while (pmsSerial.available())
            pmsSerial.read();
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

        // frame[] starts after 0x42 0x4D. Layout (16-bit values):
        // [0-1] length, [2-7] PM1/2.5/10 "CF=1",
        // [8-13] PM1/2.5/10 atmospheric (used here), [14+] particle counts
        pm1  = ((uint16_t)frame[8]  << 8) | frame[9];
        pm25 = ((uint16_t)frame[10] << 8) | frame[11];
        pm10 = ((uint16_t)frame[12] << 8) | frame[13];
        pm25_cf1 = ((uint16_t)frame[4] << 8) | frame[5];
        pmsFresh = true;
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