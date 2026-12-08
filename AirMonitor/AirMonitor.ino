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

    // A fan/mist switch can glitch the screen: re-init it 300 ms later
    if (relaySwitchedAt && millis() - relaySwitchedAt > 300)
    {
        relaySwitchedAt = 0;
        recoverDisplay();
    }

    refreshDisplay();
}
