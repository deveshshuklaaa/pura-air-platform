#ifndef SCREENS_H
#define SCREENS_H

#include "display.h"

void drawScreen_1();          // HOME
void drawScreen_2();          // MANUAL
void drawScreen_3();          // STATUS (stats menu)

void drawManualRows();        // FAN / MIST rows on the MANUAL screen

void drawCurrentReadings();   // detail pages
void drawPredictive();
void drawRawReadings();

// Draw (on = true) or erase (on = false) the highlight around an item
void drawFocus(Screen screen, int index, bool on);

#endif
