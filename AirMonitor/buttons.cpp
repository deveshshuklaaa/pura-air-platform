#include <Arduino.h>

#include "buttons.h"
#include "display.h"

// ----------------------------
// Button table
// ----------------------------

enum ButtonId
{
    B_UP,
    B_DOWN,
    B_LEFT,
    B_RIGHT,
    B_SELECT,
    BUTTON_COUNT
};

static const uint8_t buttonPins[BUTTON_COUNT] = {
    BTN_UP, BTN_DOWN, BTN_LEFT, BTN_RIGHT, BTN_SELECT
};

static const char *buttonNames[BUTTON_COUNT] = {
    "UP", "DOWN", "LEFT", "RIGHT", "SELECT"
};

// ----------------------------
// Debounce
// ----------------------------

// A reading must stay the same this long before it counts.
static const unsigned long debounceTime = 30;

static bool lastReading[BUTTON_COUNT];
static bool stableState[BUTTON_COUNT];
static unsigned long lastChange[BUTTON_COUNT];

// ----------------------------
// Initialize
// ----------------------------

void initButtons()
{
    for (int i = 0; i < BUTTON_COUNT; i++)
    {
        pinMode(buttonPins[i], INPUT);

        bool pressed = digitalRead(buttonPins[i]) == BTN_PRESSED_LEVEL;
        lastReading[i] = pressed;
        stableState[i] = pressed;   // a button held at boot won't fire
        lastChange[i] = 0;
    }
}

// ----------------------------
// Dispatch
// ----------------------------

static void onPress(int id)
{
    Serial.println(buttonNames[id]);

    switch (id)
    {
    case B_UP:     navUp();     break;
    case B_DOWN:   navDown();   break;
    case B_LEFT:   navLeft();   break;
    case B_RIGHT:  navRight();  break;
    case B_SELECT: navSelect(); break;
    }
}

// ----------------------------
// Handle Buttons
// ----------------------------

// Fires once per press (on the press edge), so holding a button
// does not repeat the action.
void handleButtons()
{
    unsigned long now = millis();

    for (int i = 0; i < BUTTON_COUNT; i++)
    {
        bool pressed = digitalRead(buttonPins[i]) == BTN_PRESSED_LEVEL;

        if (pressed != lastReading[i])
        {
            lastReading[i] = pressed;
            lastChange[i] = now;
        }
        else if (pressed != stableState[i] && now - lastChange[i] >= debounceTime)
        {
            stableState[i] = pressed;

            if (pressed)
                onPress(i);
        }
    }
}
