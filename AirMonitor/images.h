#ifndef IMAGES_H
#define IMAGES_H

#include <Arduino.h>

// ======================================================
// Monochrome Bitmaps
// ======================================================

extern const unsigned char image_battery_empty_bits[];
extern const unsigned char image_menu_settings_gear_bits[];
extern const unsigned char image_Space_bits[];

// ======================================================
// RGB565 Images
// ======================================================

extern const uint16_t image_Layer_13_pixels[];
extern const uint16_t image_Layer_14_pixels[];
// later added
extern const unsigned char image_ch_down_bits[];
extern const unsigned char image_ArrowUpFilled_bits[];
extern const unsigned char image_ArrowDownFilled_bits[];
extern const unsigned char image_Space_copy_1_bits[];
extern const unsigned char image_calendar_bits[];
extern const unsigned char image_phone_book_open_bits[];
extern const unsigned char image_chart_bits[];
extern const unsigned char image_ch_down_copy_1_bits[];

extern const uint16_t image_Layer_13_copy_1_pixels[];
#endif