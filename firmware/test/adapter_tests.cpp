#include "sensor_acquisition.h"
#include "fake_io.h"
#include <iostream>
#include <stdexcept>
namespace fake {
bool uartOk = true, wireOk = true;
unsigned uartCalls = 0, uartReads = 0, uartDeletes = 0, flushes = 0;
unsigned wireCalls = 0, commands = 0, adcCalls = 0;
int adcValue = 0;
std::vector<uint8_t> uartBytes, wireBytes;
}
HostWire Wire;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)
static void word(std::vector<uint8_t>& bytes, size_t at, uint16_t value) { bytes[at] = value >> 8; bytes[at+1] = value & 255; }
static std::vector<uint8_t> pmFrame() {
  std::vector<uint8_t> bytes(32); bytes[0]=0x42; bytes[1]=0x4d; word(bytes,2,28);
  word(bytes,10,11); word(bytes,12,19); word(bytes,14,45);
  uint16_t sum=0; for(unsigned i=0;i<30;++i)sum+=bytes[i]; word(bytes,30,sum); return bytes;
}
int main() {
 try {
  if (!board::sensorIo) {
    fake::reset(); SensorAcquisition sensors;
    CHECK(!sensors.begin(0)); sensors.tick(172800000);
    CHECK(fake::uartCalls==0 && fake::wireCalls==0 && fake::adcCalls==0);
    CHECK(!sensors.pm().valid && !sensors.scd().valid && !sensors.snapshot(172800000).mqAvailable);
    std::cout<<"ADAPTER_DEFAULTS_PASS count=1\n"; return 0;
  }
  // Synthetic host flags suppress the DA guard only for stubbed transport tests.
  // This is not an approved board map and is never used by the ESP32 build.
  fake::reset(); fake::uartOk=false;
  SensorAcquisition missingPms; CHECK(!missingPms.begin(0));
  CHECK(fake::wireCalls==1);
  missingPms.tick(1000); missingPms.tick(1500); missingPms.tick(6500);
  fake::wireBytes={0,1,0}; fake::wireBytes[2]=pura::crc8(fake::wireBytes.data(),2);
  missingPms.tick(6501);
  fake::wireBytes.assign(9,0); word(fake::wireBytes,0,460); word(fake::wireBytes,3,25690); word(fake::wireBytes,6,31457);
  for(unsigned i=0;i<9;i+=3)fake::wireBytes[i+2]=pura::crc8(fake::wireBytes.data()+i,2);
  missingPms.tick(6502);
  CHECK(!missingPms.pm().valid && missingPms.scd().valid && missingPms.scd().co2==460);

  fake::reset(); fake::wireOk=false;
  SensorAcquisition missingScd; CHECK(!missingScd.begin(0));
  fake::uartBytes=pmFrame(); missingScd.tick(1000);
  CHECK(missingScd.pm().valid && !missingScd.scd().valid && fake::uartDeletes==0);
  CHECK(missingScd.pm().sampled==1000);
  fake::uartBytes=pmFrame(); missingScd.tick(2000);
  CHECK(fake::flushes==1 && missingScd.pm().sampled==1000);
  fake::uartBytes=pmFrame(); missingScd.tick(2010);
  CHECK(missingScd.pm().sampled==2010);

  fake::reset(); SensorAcquisition mq; mq.begin(0);
  mq.tick(30000); CHECK(fake::adcCalls==0 && !mq.snapshot(30000).mqAvailable);
  mq.tick(172800000); const auto sample=mq.snapshot(172800000);
  CHECK(fake::adcCalls==1 && sample.mqAvailable && sample.mqRaw==0 && sample.mqSampled==172800000);
  std::cout<<"ADAPTER_FAILURE_ISOLATION_PASS count=3\n"; return 0;
 } catch(const std::exception& e) { std::cerr<<"ADAPTER_FAIL "<<e.what()<<'\n'; return 1; }
}
