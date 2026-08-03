#pragma once

#include <Arduino.h>
#include "structs.h"

void initUART();

void sendSensorPacket(
    const SensorData &data,
    DeviceMode mode
);

void sendModePacket(
    DeviceMode mode
);

void handleUARTReceive();