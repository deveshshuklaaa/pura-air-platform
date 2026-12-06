#pragma once
//==================================================
// Product Information
//==================================================
#define PRODUCT_NAME        "Pura Air"
#define DEVICE_TYPE         "PURA_AIR_V2"
#define FIRMWARE_VERSION    "2.0.0"
#define DEVICE_ID           "TEST-001"
//==================================================
// Firebase
//==================================================
// API_KEY and DATABASE_URL live in secrets.h (git-ignored).
// New checkout: copy secrets.example.h to secrets.h and fill it in.
#include "secrets.h"
//==================================================
// Sensor Pins
//==================================================
#define PMS_RX_PIN          25
#define PMS_TX_PIN          26
#define MQ135_PIN           34
#define I2C_SDA_PIN         21
#define I2C_SCL_PIN         22
//==================================================
// UART (ESP1 <-> ESP2)
//==================================================
#define ESP2_RX_PIN         16
#define ESP2_TX_PIN         17
#define UART_BAUDRATE       115200
//==================================================
// Timing
//==================================================
#define SENSOR_READ_INTERVAL 1000UL
#define FIREBASE_UPLOAD_INTERVAL    5000UL
#define UART_SEND_INTERVAL          5000UL
#define HEARTBEAT_INTERVAL          30000UL
#define MODE_POLL_INTERVAL          3000UL   // check the app's state/mode
//==================================================
// Reading processing (see processing.cpp)
//==================================================
// Readings are averaged over about this many seconds.
// Bigger = steadier but slower to react.
#define SMOOTHING_SECONDS           120.0f