#ifndef UART_H
#define UART_H

#include <Arduino.h>

// =============================
// UART
// =============================

void initUART();
void handleUART();

// ESP2 -> ESP1
void sendModeToESP1(const String &mode);   // "MODE:<mode>"
void sendRelayStateToESP1();               // "FAN:<0|1>" and "MIST:<0|1>"

#endif
