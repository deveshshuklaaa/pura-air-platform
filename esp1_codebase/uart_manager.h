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

// Tell ESP2 to switch its relays: "FAN:<0|1>" and "MIST:<0|1>"
void sendRelayCommand(bool fan, bool mist);

void handleUARTReceive();