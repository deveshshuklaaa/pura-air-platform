#pragma once

#include <Arduino.h>

int calculateAQI(float pm25, float pm10);

const char* getDominantPollutant(float pm25, float pm10);