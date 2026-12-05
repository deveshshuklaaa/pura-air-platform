#pragma once
#include "fake_io.h"
using uart_port_t = int;
constexpr int UART_NUM_2 = 2, UART_DATA_8_BITS = 8, UART_PARITY_DISABLE = 0;
constexpr int UART_STOP_BITS_1 = 1, UART_HW_FLOWCTRL_DISABLE = 0, UART_SCLK_APB = 0;
constexpr int UART_PIN_NO_CHANGE = -1, ESP_OK = 0;
struct uart_config_t { int baud_rate, data_bits, parity, stop_bits, flow_ctrl, source_clk; };
inline int uart_param_config(int, const uart_config_t*) { ++fake::uartCalls; return fake::uartOk ? 0 : -1; }
inline int uart_set_pin(int, int, int, int, int) { return 0; }
inline int uart_driver_install(int, int, int, int, void*, int) { return 0; }
inline int uart_driver_delete(int) { ++fake::uartDeletes; return 0; }
inline int uart_flush_input(int) { ++fake::flushes; fake::uartBytes.clear(); return 0; }
inline int uart_read_bytes(int, uint8_t* out, size_t capacity, int) {
  ++fake::uartReads; const auto count = std::min(capacity, fake::uartBytes.size());
  std::copy_n(fake::uartBytes.begin(), count, out);
  fake::uartBytes.erase(fake::uartBytes.begin(), fake::uartBytes.begin() + count);
  return static_cast<int>(count);
}
