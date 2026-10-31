#include "display.h"
#include "buttons.h"
#include "uart.h"
#include "relays.h"
#include "data.h"

void setup()
{
    Serial.begin(115200);

    initDisplay();
    initButtons();
    initUART();
    initRelays();

    showHomeScreen();
}

void loop()
{
    handleButtons();

    handleUART();

    refreshDisplay();
}
