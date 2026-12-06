#pragma once
#include <Arduino.h>
#include "structs.h"

// Initialization
void initFirebase();
// Upload Functions
bool pushSensorData();
bool uploadState();
bool uploadStatus();
void uploadHeartbeat();
// SMART mode: read forecast/fan and forecast/mist and pass them on
bool readForecastOutputs();

// Mode changed on the device: write it to state/mode (retries until it works)
void requestModeUpload();
// Mode sync: polls state/mode every MODE_POLL_INTERVAL, sends pending uploads
void firebaseLoop();