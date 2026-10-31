#ifndef BUTTONS_H
#define BUTTONS_H

// ==========================
// Button Pins
// ==========================

#define BTN_UP      25
#define BTN_DOWN    26
#define BTN_LEFT    33
#define BTN_RIGHT   32
#define BTN_SELECT  35   // input-only pin, needs an external pull-down

// Level a pin reads while its button is pressed.
// Buttons are wired to 3.3V with a pull-down, so pressed = HIGH.
#define BTN_PRESSED_LEVEL HIGH

// ==========================
// Functions
// ==========================

void initButtons();
void handleButtons();

#endif
