#pragma once
#include <Arduino.h>
#include "structs.h"

// Initialization
void initFirebase();
// Upload Functions
bool pushSensorData();
bool uploadState();
bool uploadStatus();
bool updateModeInFirebase(DeviceMode mode);
void uploadHeartbeat();
// Firebase Stream Handler
void firebaseLoop();