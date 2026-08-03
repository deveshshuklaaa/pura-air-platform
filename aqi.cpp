#include "aqi.h"

static int calculatePM25AQI(float c)
{
    float Clow, Chigh;
    int Ilow, Ihigh;

    if (c <= 12.0)
    {
        Clow = 0.0;
        Chigh = 12.0;
        Ilow = 0;
        Ihigh = 50;
    }
    else if (c <= 35.4)
    {
        Clow = 12.1;
        Chigh = 35.4;
        Ilow = 51;
        Ihigh = 100;
    }
    else if (c <= 55.4)
    {
        Clow = 35.5;
        Chigh = 55.4;
        Ilow = 101;
        Ihigh = 150;
    }
    else if (c <= 150.4)
    {
        Clow = 55.5;
        Chigh = 150.4;
        Ilow = 151;
        Ihigh = 200;
    }
    else if (c <= 250.4)
    {
        Clow = 150.5;
        Chigh = 250.4;
        Ilow = 201;
        Ihigh = 300;
    }
    else
    {
        Clow = 250.5;
        Chigh = 500.4;
        Ilow = 301;
        Ihigh = 500;
    }

    return ((Ihigh - Ilow) / (Chigh - Clow)) * (c - Clow) + Ilow;
}

static int calculatePM10AQI(float c)
{
    float Clow, Chigh;
    int Ilow, Ihigh;

    if (c <= 54)
    {
        Clow = 0;
        Chigh = 54;
        Ilow = 0;
        Ihigh = 50;
    }
    else if (c <= 154)
    {
        Clow = 55;
        Chigh = 154;
        Ilow = 51;
        Ihigh = 100;
    }
    else if (c <= 254)
    {
        Clow = 155;
        Chigh = 254;
        Ilow = 101;
        Ihigh = 150;
    }
    else if (c <= 354)
    {
        Clow = 255;
        Chigh = 354;
        Ilow = 151;
        Ihigh = 200;
    }
    else if (c <= 424)
    {
        Clow = 355;
        Chigh = 424;
        Ilow = 201;
        Ihigh = 300;
    }
    else
    {
        Clow = 425;
        Chigh = 604;
        Ilow = 301;
        Ihigh = 500;
    }

    return ((Ihigh - Ilow) / (Chigh - Clow)) * (c - Clow) + Ilow;
}

int calculateAQI(float pm25, float pm10)
{
    int pm25AQI = calculatePM25AQI(pm25);

    int pm10AQI = calculatePM10AQI(pm10);

    return max(pm25AQI, pm10AQI);
}

const char* getDominantPollutant(float pm25, float pm10)
{
    int pm25AQI = calculatePM25AQI(pm25);

    int pm10AQI = calculatePM10AQI(pm10);

    if (pm25AQI >= pm10AQI)
        return "pm25";

    return "pm10";
}