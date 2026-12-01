#include "network_worker.h"
#include "http_transport.h"
#include "sensors.h"
#include "structs.h"
#include "legacy_io.h"
#include <Wire.h>
#include <functional>
#include <iostream>
#include <limits>
#include <stdexcept>

namespace legacy_io {
uint64_t now = 0;
bool scdFresh = false;
float co2 = 460.125f, temperature = 23.5f, humidity = 48.25f;
int raw = 912, uart = -1, baud = 0, rx = -1, tx = -1, sda = -1, scl = -1;
std::vector<uint8_t> bytes;
}
LegacyConsole Serial;
LegacyWire Wire;
NetworkWorker phase3cNetwork;
uint64_t uptimeMs() { return legacy_io::now; }

// Host substitutes for peripheral/local and OLD cloud dependencies. The
// uploaded loop/AQI/structs/sensor code itself is compiled. No Firebase SDK,
// Arduino network stack, ESP2 display, relay or real UART is linked.
static unsigned localReceives = 0, localSends = 0, wifiLoops = 0, wifiOwners = 0;
static bool wifiUp = false;
void initUART() {}
void handleUARTReceive() { ++localReceives; deviceState.fanOn = !deviceState.fanOn; }
void sendSensorPacket(const SensorData&, DeviceMode) { ++localSends; }
void initWiFi() { ++wifiOwners; }
void wifiLoop() { ++wifiLoops; }
bool isWiFiConnected() { return wifiUp; }
void initFirebase() {}
void firebaseLoop() {}
bool pushSensorData() { return false; }
bool uploadState() { return false; }
bool uploadStatus() { return false; }
void uploadHeartbeat() {}
bool readForecastOutputs() { return false; }
void setup();
void loop();
extern unsigned long lastSensorRead, lastFirebaseUpload, lastUARTTransmit, lastHeartbeat;

using namespace pura;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)
static int passed = 0;
static void test(const char* name, const std::function<void()>& fn) {
  fn(); ++passed; std::cerr << "PASS legacy-worker " << name << '\n';
}
constexpr uint64_t epoch = 1792585800000ULL; // Synthetic host clock only.
struct Http : HttpTransport {
  int status = 503;
  std::vector<std::string> bodies, ids;
  int post(const std::string& id, const std::string& json) override {
    ids.push_back(id); bodies.push_back(json); return status;
  }
};
static void frame(unsigned pm = 34, bool good = true) {
  auto& b = legacy_io::bytes; b.assign(32,0); b[0]=0x42; b[1]=0x4d; b[3]=28;
  b[5]=100; b[7]=200; b[9]=250; // CF=1 deliberately differs.
  b[11]=11; b[12]=pm>>8; b[13]=pm&255; b[15]=45;
  unsigned sum=0; for(unsigned i=0;i<30;++i)sum+=b[i];
  b[30]=sum>>8; b[31]=(sum&255) ^ (good ? 0 : 1);
}
struct Fixture {
  Clock clock;
  NetworkWorker::Session session;
  Http http;
  explicit Fixture(bool synchronized = true, uint64_t interval = 0, const char* boot = "synthetic-boot")
      : session("TEST-001", boot, clock, 30000, interval) {
    if (synchronized) CHECK(clock.synchronize(epoch,1000));
    phase3cNetwork.attachForTest(session);
    legacy_io::now=0; legacy_io::bytes.clear(); legacy_io::scdFresh=false;
    legacy_io::co2=460.125f; legacy_io::temperature=23.5f; legacy_io::humidity=48.25f;
    legacy_io::raw=912; wifiUp=false;
    localReceives=localSends=wifiLoops=wifiOwners=0;
    lastSensorRead=lastFirebaseUpload=lastUARTTransmit=lastHeartbeat=0;
    deviceState = DeviceState{}; setup();
    CHECK(wifiOwners==1); // Legacy setup is the only (mock) Wi-Fi owner.
  }
  void acquire(uint64_t now, bool pm = true, bool scd = false, unsigned value = 34) {
    legacy_io::now=now; legacy_io::scdFresh=scd; if(pm)frame(value);
    loop(); // Exact uploaded loop, with only the reviewed submission addition.
  }
  void work(bool wifi = true, bool timeValid = true) {
    phase3cNetwork.tickForTest(http,wifi,timeValid,legacy_io::now);
  }
};
static std::string emitted() {
  Fixture f; f.acquire(50000,true,true); f.work(); CHECK(f.http.bodies.size()==1);
  return f.http.bodies.front();
}
int main(int argc, char** argv) {
 try {
  if(argc>1 && std::string(argv[1])=="--emit") { std::cout<<emitted()<<'\n'; return 0; }
  test("startup metadata and original UART1/pins/warmup are preserved", [] {
    Fixture f; const auto& m=legacySensorMetadata();
    CHECK(m.pmState==AcquisitionState::Startup && m.scdState==AcquisitionState::Startup);
    CHECK(m.mqState==AcquisitionState::Startup && !m.snapshot().pm.valid);
    CHECK(legacy_io::uart==1 && legacy_io::baud==9600 && legacy_io::rx==25 && legacy_io::tx==26);
    CHECK(legacy_io::sda==21 && legacy_io::scl==22);
    f.acquire(1000); f.work(); CHECK(!m.snapshot().pm.valid && f.session.outbox().size()==0);
  });
  test("successful actual legacy frame reaches adapter serializer outbox and worker", [] {
    Fixture f; f.acquire(50000,true,true); f.work();
    CHECK(f.http.ids.size()==1 && f.http.ids[0]=="TEST-001");
    const auto& j=f.http.bodies[0];
    for(const auto* s:{"\"pm1\":11.00","\"pm25\":34.00","\"pm10\":45.00",
        "\"co2\":460.125","\"temperature\":23.5","\"humidity\":48.25","\"mq135_raw\":912"})
      CHECK(j.find(s)!=std::string::npos);
    for(const auto* s:{"pm25_raw","gas_index","voc_index","counter"})CHECK(j.find(s)==std::string::npos);
    CHECK(legacySensorMetadata().pmState==AcquisitionState::Fresh && f.session.sequence()==1);
    CHECK(sensorData.pm25==34 && sensorData.aqi>0);
  });
  test("cached PMS and SCD retain success times and cannot create duplicates", [] {
    Fixture f; f.acquire(50000,true,true); f.work(); f.acquire(51000,false); f.work();
    const auto& m=legacySensorMetadata(); CHECK(m.pmState==AcquisitionState::Cached);
    CHECK(m.scdState==AcquisitionState::Cached && m.snapshot().pm.sampled==50000 && m.snapshot().scd.sampled==50000);
    CHECK(::pm25==34 && f.session.sequence()==1);
  });
  test("bad checksum marks invalid metadata without changing legacy cached values", [] {
    Fixture f; f.acquire(50000); f.work(); legacy_io::now=51000; frame(99,false); loop(); f.work();
    CHECK(legacySensorMetadata().pmState==AcquisitionState::Invalid);
    CHECK(!legacySensorMetadata().snapshot().pm.valid && legacySensorMetadata().snapshot().pm.sampled==50000 && ::pm25==34 && f.session.sequence()==1);
    f.acquire(52000); f.work(); CHECK(f.session.sequence()==2);
  });
  test("missing optional SCD and invalid ADC omit only optional fields", [] {
    Fixture f; legacy_io::raw=-1; f.acquire(50000); f.work();
    CHECK(f.http.bodies.size()==1);
    for(const auto* s:{"co2","temperature","humidity","mq135_raw"})CHECK(f.http.bodies[0].find(s)==std::string::npos);
    CHECK(legacySensorMetadata().scdState==AcquisitionState::Startup && legacySensorMetadata().mqState==AcquisitionState::Invalid);
  });
  test("invalid SCD omitted and raw ADC zero is preserved without concentration", [] {
    Fixture f; legacy_io::co2=std::numeric_limits<float>::quiet_NaN(); legacy_io::raw=0;
    f.acquire(50000,true,true); f.work(); const auto& j=f.http.bodies[0];
    CHECK(legacySensorMetadata().scdState==AcquisitionState::Invalid);
    CHECK(j.find("co2")==std::string::npos && j.find("\"mq135_raw\":0")!=std::string::npos);
  });
  test("out-of-range ADC is omitted and optional cached measurements expire", [] {
    Fixture f; f.acquire(50000,true,true); f.work(); legacy_io::raw=4096;
    f.acquire(66000); f.work(); CHECK(f.session.sequence()==2);
    CHECK(legacySensorMetadata().snapshot().mqSampled==50000);
    // Inspect the second admitted event after accepting the older head.
    f.http.status=202; legacy_io::now=70000; f.work(); f.work();
    const auto& j=f.http.bodies.back(); CHECK(j.find("co2")==std::string::npos && j.find("mq135_raw")==std::string::npos);
  });
  test("invalid optional readings do not renew previous success timestamps", [] {
    Fixture f; f.acquire(50000,true,true); f.work();
    legacy_io::co2=0; legacy_io::raw=-1; f.acquire(51000,true,true);
    const auto& m=legacySensorMetadata();
    CHECK(m.scdState==AcquisitionState::Invalid && m.mqState==AcquisitionState::Invalid);
    CHECK(m.snapshot().scd.sampled==50000 && m.snapshot().mqSampled==50000);
    CHECK(!m.snapshot().scd.valid && !m.snapshot().mqAvailable);
  });
  test("no UTC means no event; pre-anchor cached reading remains ineligible", [] {
    Fixture f(false); f.acquire(50000); f.work(); CHECK(f.session.sequence()==0);
    CHECK(f.clock.synchronize(epoch,51000)); legacy_io::now=51000; f.work(); CHECK(f.session.sequence()==0);
    f.acquire(52000); f.work(); CHECK(f.session.sequence()==1);
    CHECK(f.http.bodies[0].find("\"timestamp\":"+std::to_string(epoch+1000))!=std::string::npos);
  });
  test("retry retains original identity sequence UTC and every serialized byte", [] {
    Fixture f; f.acquire(50000); f.work(); const auto original=f.http.bodies.front();
    CHECK(f.clock.synchronize(epoch+99999,50500)); f.http.status=-1; legacy_io::now=51000; f.work();
    f.http.status=202; legacy_io::now=53000; f.work();
    CHECK(f.http.bodies.size()==3 && f.http.bodies[1]==original && f.http.bodies[2]==original);
    CHECK(f.session.sequence()==1 && f.session.outbox().accepted==1);
  });
  test("full outbox never stops uploaded acquisition loop or local callbacks", [] {
    Fixture f; for(unsigned i=0;i<8;++i) { f.acquire(50000+i*1000); f.work(false); }
    CHECK(f.session.outbox().size()==4 && f.session.sequence()==4 && f.session.outbox().dropped==4);
    CHECK(localReceives==8 && wifiLoops==8 && localSends==2 && deviceState.lastSensorRead==57000);
    CHECK(legacySensorMetadata().snapshot().pm.sampled==57000 && f.http.bodies.empty() && wifiOwners==1);
  });
  test("network auth clock and serialization failures leave local processing live", [] {
    for(int kind=0;kind<4;++kind) {
      Fixture f(kind!=2,0,kind==3 ? "invalid/boot" : "synthetic-boot");
      f.http.status=kind==0 ? -1 : 401;
      for(unsigned i=0;i<7;++i) { f.acquire(50000+i*1000); f.work(); }
      CHECK(localReceives==7 && wifiLoops==7 && localSends==2 && deviceState.lastSensorRead==56000);
      if(kind>=2) CHECK(f.session.sequence()==0 && f.http.bodies.empty());
      if(kind==1) CHECK(f.session.outbox().unauthorized());
    }
  });
  test("existing latest-sample mailbox overwrites without delaying local work", [] {
    Fixture f; f.acquire(50000); f.acquire(51000,true,false,42); f.work();
    CHECK(f.session.sequence()==1 && f.http.bodies.size()==1);
    CHECK(f.http.bodies[0].find("\"pm25\":42.00")!=std::string::npos && localReceives==2);
  });
  test("worker retains its event cadence while legacy acquisition runs each second", [] {
    Fixture f(true,10000); for(unsigned i=0;i<11;++i) {f.acquire(50000+i*1000); f.work(false);}
    CHECK(f.session.sequence()==2 && localReceives==11 && deviceState.lastSensorRead==60000);
  });
  test("actual ESP HTTP transport is locked even with production-shaped identity", [] {
    static_assert(!networkPublishEnabled,"publication must be disabled");
    EspHttpTransport http; CHECK(http.post("TEST-001",emitted())==-1);
  });
  std::cout<<"LEGACY_WORKER_PASS count="<<passed<<'\n'; return 0;
 } catch(const std::exception& e) {std::cerr<<"LEGACY_WORKER_FAIL "<<e.what()<<'\n'; return 1;}
}
