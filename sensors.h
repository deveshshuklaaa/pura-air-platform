#pragma once

#include <Arduino.h>

extern float co2;
extern float temperature;
extern float humidity;

extern uint16_t pm1;
extern uint16_t pm25;
extern uint16_t pm10;

extern int mq135_raw;

void initSensors();

void readSensors();