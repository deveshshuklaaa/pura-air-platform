#include "processing.h"

#include "config.h"
#include "structs.h"
#include "sensors.h"
#include "aqi.h"

// --------------------------------------------------
// Exponential moving average with a time constant.
// Works with an uneven read rate (Firebase calls can
// make some loops slower than others).
// --------------------------------------------------
class Smoother
{
public:
    explicit Smoother(float seconds) : tau(seconds) {}

    float update(float x, unsigned long now)
    {
        if (!started)
        {
            value = x;
            started = true;
        }
        else
        {
            float dt = (now - lastTime) / 1000.0f;
            float a = dt / (tau + dt);
            value += a * (x - value);
        }
        lastTime = now;
        return value;
    }

    bool ready() const { return started; }
    void reset() { started = false; }
    float get() const { return value; }

private:
    float tau;
    float value = 0;
    bool started = false;
    unsigned long lastTime = 0;
};

static Smoother sCO2(SMOOTHING_SECONDS);
static Smoother sTemp(SMOOTHING_SECONDS);
static Smoother sHum(SMOOTHING_SECONDS);
static Smoother sPM1(SMOOTHING_SECONDS);
static Smoother sPM25(SMOOTHING_SECONDS);
static Smoother sPM10(SMOOTHING_SECONDS);
static Smoother sMQ(SMOOTHING_SECONDS);

// PMS7003 PM2.5 correction (US EPA / Barkjohn 2021)
static float correctPM25(float pm25cf1, float rh)
{
    float corrected = 0.524f * pm25cf1 - 0.0862f * rh + 5.75f;
    return corrected < 0 ? 0 : corrected;
}

void resetCO2Smoothing()
{
    sCO2.reset();
}

void processReadings(unsigned long now)
{
    // ---------- SCD40: CO2 / temperature / humidity ----------
    if (scdFresh)
    {
        scdFresh = false;
        sCO2.update(co2, now);
        sTemp.update(temperature, now);
        sHum.update(humidity, now);
    }

    // ---------- PMS7003 ----------
    if (pmsFresh)
    {
        pmsFresh = false;

        // Humidity for the correction; 50 % if the SCD40 has no reading yet
        float rh = sHum.ready() ? sHum.get() : 50.0f;

        float pm25c = correctPM25(pm25_cf1, rh);

        // PM2.5 can't be more than PM10
        if (pm25c > pm10)
            pm25c = pm10;

        sPM1.update(pm1 < pm25c ? pm1 : pm25c, now);
        sPM25.update(pm25c, now);
        sPM10.update(pm10, now);
    }

    // ---------- MQ135 ----------
    sMQ.update(mq135_raw, now);

    // ---------- Results ----------
    sensorData.co2         = sCO2.get();
    sensorData.temperature = sTemp.get();
    sensorData.humidity    = sHum.get();
    sensorData.pm1         = (uint16_t)lroundf(sPM1.get());
    sensorData.pm25        = (uint16_t)lroundf(sPM25.get());
    sensorData.pm10        = (uint16_t)lroundf(sPM10.get());
    sensorData.mq135_raw   = (int)lroundf(sMQ.get());

    // Raw PM2.5 kept for reference (uploaded to Firebase as pm25_raw)
    sensorData.pm25_raw    = pm25;

    // AQI only once PM data exists; 0 until then
    sensorData.aqi = sPM25.ready()
        ? calculateAQI(sPM25.get(), sPM10.get())
        : 0;
}
