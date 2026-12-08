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

    // The screen can lose its setup on a power dip (ESP1 Wi-Fi start-up, fan/mist
    // switching) and then shows plain white. Re-init and redraw:
    //  - 300 ms after a relay change
    //  - 8 s after power-on (ESP1 has joined Wi-Fi by then)
    //  - every 30 s as a safety net (one short blink)
    static bool bootRecovered = false;
    static unsigned long lastRecover = 0;
    unsigned long now = millis();
    bool recover = false;
    if (relaySwitchedAt && now - relaySwitchedAt > 300)
    {
        relaySwitchedAt = 0;
        recover = true;
    }
    if (!bootRecovered && now > 8000)
    {
        bootRecovered = true;
        recover = true;
    }
    if (now - lastRecover > 30000)
        recover = true;
    if (recover)
    {
        lastRecover = now;
        recoverDisplay();
    }

    refreshDisplay();
}
