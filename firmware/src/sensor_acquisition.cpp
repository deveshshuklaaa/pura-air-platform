#include "sensor_acquisition.h"
#include <Arduino.h>

bool SensorAcquisition::begin(uint64_t now) {
  if (!board::sensorIo) return false;
  if (!pmsInitialized_ && now >= nextPmsInit_) {
    nextPmsInit_ = now + 10000;
    // Optional TX requires explicit local configuration; no PMS commands.
    uart_config_t cfg{};
    cfg.baud_rate = board::pmsBaud; cfg.data_bits = UART_DATA_8_BITS;
    cfg.parity = UART_PARITY_DISABLE; cfg.stop_bits = UART_STOP_BITS_1;
    cfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE; cfg.source_clk = UART_SCLK_APB;
    pmsInitialized_ = uart_param_config(pmsUartPort, &cfg) == ESP_OK &&
        uart_set_pin(pmsUartPort, board::pmsTx, board::pmsRx, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) == ESP_OK &&
        uart_driver_install(pmsUartPort, 2048, 0, 0, nullptr, 0) == ESP_OK;
    if (!pmsInitialized_) uart_driver_delete(pmsUartPort);
  }
  if (!i2cInitialized_ && now >= nextI2cInit_) {
    nextI2cInit_ = now + 10000;
    i2cInitialized_ = Wire.begin(board::sda, board::scl, 100000);
    if (i2cInitialized_) Wire.setTimeOut(50);
  }
  if (board::mqEnabled && !adcInitialized_) {
    analogReadResolution(12); analogSetPinAttenuation(board::mqAdc, ADC_11db);
    adcInitialized_ = true;
  }
  return pmsInitialized_ && i2cInitialized_;
}
bool SensorAcquisition::command(uint16_t word) {
  Wire.beginTransmission(0x62); Wire.write(static_cast<uint8_t>(word >> 8)); Wire.write(static_cast<uint8_t>(word));
  return Wire.endTransmission() == 0;
}
bool SensorAcquisition::read(uint8_t* bytes, size_t size) {
  if (Wire.requestFrom(static_cast<uint8_t>(0x62), static_cast<uint8_t>(size)) != size) {
    while (Wire.available()) Wire.read();
    return false;
  }
  for (size_t i = 0; i < size; ++i) { if (!Wire.available()) return false; bytes[i] = Wire.read(); }
  return true;
}
void SensorAcquisition::tick(uint64_t now) {
  if (!board::sensorIo) return;
  if (!pmsInitialized_ || !i2cInitialized_) begin(now);
  if (pmsInitialized_) {
    // A stalled acquisition task must not relabel old UART bytes as fresh.
    if (lastTick_ && now - lastTick_ > 500) uart_flush_input(pmsUartPort);
    uint8_t bytes[256];
    const int count = uart_read_bytes(pmsUartPort, bytes, sizeof(bytes), 0);
    for (int i = 0; i < count; ++i) pms_.feed(bytes[i], now);
  }
  lastTick_ = now;
  // Allow at least the datasheet power-up interval before the first I2C command.
  if (i2cInitialized_ && now >= 1000) scd_.tick(*this, now);
  if (board::mqEnabled && now >= board::mqWarmupMs && now >= nextAdc_) {
    mqRaw_ = analogRead(board::mqAdc); lastAdc_ = now; nextAdc_ = now + 1000;
  }
}
