#pragma once

#include <Arduino.h>

extern float co2;
extern float temperature;
extern float humidity;

extern uint16_t pm1;
extern uint16_t pm25;
extern uint16_t pm10;
extern uint16_t pm25_cf1;

extern int mq135_raw;

// True when a new reading arrived since processReadings() last ran
extern bool scdFresh;
extern bool pmsFresh;

void initSensors();

// SCD40 fresh-air calibration; see sensors.cpp
bool calibrateCO2(uint16_t referencePpm, float &correction);

void readSensors();