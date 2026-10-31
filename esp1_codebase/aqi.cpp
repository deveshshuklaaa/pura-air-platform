#include "aqi.h"

// ==================================================
// Indian National AQI (CPCB) from PM2.5 and PM10
// ==================================================
//
//   AQI       Category       PM2.5 (ug/m3)   PM10 (ug/m3)
//   0-50      Good           0-30            0-50
//   51-100    Satisfactory   31-60           51-100
//   101-200   Moderate       61-90           101-250
//   201-300   Poor           91-120          251-350
//   301-400   Very Poor      121-250         351-430
//   401-500   Severe         250+            430+
//
// Each band is linear. Bands are joined end to end (e.g. 30 -> 60)
// so decimal values from the smoothing never fall into a gap.
// The NAQI is the highest of the pollutant sub-indices.

struct Band { float cLow, cHigh; int iLow, iHigh; };

static const Band PM25_BANDS[] = {
    {0,   30,  0,   50},
    {30,  60,  50,  100},
    {60,  90,  100, 200},
    {90,  120, 200, 300},
    {120, 250, 300, 400},
    {250, 380, 400, 500},
};

static const Band PM10_BANDS[] = {
    {0,   50,  0,   50},
    {50,  100, 50,  100},
    {100, 250, 100, 200},
    {250, 350, 200, 300},
    {350, 430, 300, 400},
    {430, 510, 400, 500},
};

static int subIndex(float c, const Band *bands, int count)
{
    if (c <= 0)
        return 0;

    for (int i = 0; i < count; i++)
    {
        const Band &b = bands[i];
        if (c <= b.cHigh)
            return (int)lroundf(b.iLow + (c - b.cLow) * (b.iHigh - b.iLow) / (b.cHigh - b.cLow));
    }

    return 500;   // above the top band
}

static int pm25Index(float c) { return subIndex(c, PM25_BANDS, 6); }
static int pm10Index(float c) { return subIndex(c, PM10_BANDS, 6); }

int calculateAQI(float pm25, float pm10)
{
    return max(pm25Index(pm25), pm10Index(pm10));
}

const char* getDominantPollutant(float pm25, float pm10)
{
    return pm25Index(pm25) >= pm10Index(pm10) ? "pm25" : "pm10";
}
