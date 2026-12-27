// Local feasibility probe only. Accept one published test identity and an
// offline fakechain on IPv4 loopback. No wallet RPC server, file, relay or USB.
#include <array>
#include <chrono>
#include <cstring>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include "wallet/wallet2.h"
#include "rpc/core_rpc_server_commands_defs.h"
#include "cryptonote_basic/cryptonote_format_utils.h"
#include "rapidjson/document.h"
#include "rapidjson/stringbuffer.h"
#include "rapidjson/writer.h"
#include "string_tools.h"
#include "memwipe.h"
#include "version.h"
extern "C" {
#include "crypto/crypto-ops.h"
}

namespace {
using Wallet = tools::wallet2;
using Json = rapidjson::Value;
using Writer = rapidjson::Writer<rapidjson::StringBuffer>;
// Public, disposable identity in monero-cli/fixtures/host-adapter/base-request.json.
constexpr char fixture[] = "44jKQv6ZKMd5ecLLmkNJGi7azgSptEq8ki7TFiat1TfLfdDQ1tQ7ZYa3cRh7X2uRwvLDjddWh97ajeyhR2seKSECQeDx1WR";
constexpr size_t max_outputs = 64;
struct Line {
  std::array<char, 1024> bytes{};
  ~Line() { memwipe(bytes.data(), bytes.size()); }
};

void check(bool ok) {
  if (!ok) throw std::runtime_error("refused");
}

boost::string_ref field(const Json &request, const char *key) {
  check(request.HasMember(key) && request[key].IsString());
  const auto &value = request[key];
  return {value.GetString(), value.GetStringLength()};
}

uint64_t chain_height(Wallet &wallet) {
  cryptonote::COMMAND_RPC_GET_INFO::request request{};
  cryptonote::COMMAND_RPC_GET_INFO::response info{};
  check(wallet.invoke_http_json("/get_info", request, info, std::chrono::seconds(4)));
  check(info.status == "OK" && info.offline && info.nettype == "fakechain" &&
        !info.testnet && !info.stagenet && info.height > 0 && info.height <= 10000);
  return info.height;
}

void open_watch(Wallet &wallet, const Json &request) {
  // A fixed set of required fields and count also reject duplicates.
  check(request.MemberCount() == 5 && field(request, "address") == fixture &&
        request.HasMember("port") && request["port"].IsUint() &&
        request.HasMember("restoreHeight") && request["restoreHeight"].IsUint());
  const auto port = request["port"].GetUint(), height = request["restoreHeight"].GetUint();
  check(port >= 1024 && port <= 65535);
  cryptonote::address_parse_info address{};
  check(cryptonote::get_account_address_from_str(address, cryptonote::MAINNET, fixture) &&
        !address.is_subaddress && !address.has_payment_id);
  const auto text = field(request, "viewKey");
  crypto::secret_key view{};
  crypto::public_key pub{};
  check(text.size() == 64 && epee::string_tools::hex_to_pod(text, view) &&
        sc_check(reinterpret_cast<const unsigned char *>(&view)) == 0 &&
        crypto::secret_key_to_public_key(view, pub) && pub == address.address.m_view_public_key);

  wallet.set_subaddress_lookahead(1, 8);
  wallet.set_refresh_type(Wallet::RefreshFull);
  wallet.set_refresh_from_block_height(height);
  wallet.explicit_refresh_from_block_height(true);
  wallet.generate("", epee::wipeable_string(), address.address, view, false);
  check(wallet.watch_only() && wallet.get_account().get_keys().m_account_address == address.address);
  check(wallet.init("http://127.0.0.1:" + std::to_string(port), boost::none, "", 0, false,
                    epee::net_utils::ssl_support_t::e_ssl_support_disabled));
  check(height < chain_height(wallet));
  // Fakechain starts at the latest fork even at height 1. Match Vault's
  // local-regtest flag only after checking for an offline fakechain.
  wallet.allow_mismatched_daemon_version(true);
}

void output_key(Writer &writer, const crypto::public_key &key) {
  writer.String(epee::string_tools::pod_to_hex(key).c_str());
}

// Same wire shape as Vault's reviewed output-export decoder. Let Core
// perform discovery and amount decoding. Never turn uint64s into doubles.
void export_outputs(Wallet &wallet, Writer &writer) {
  check(wallet.get_num_transfer_details() <= max_outputs);
  const auto data = wallet.export_outputs(true);
  const auto &entries = std::get<2>(data);
  check(std::get<0>(data) == 0 && std::get<1>(data) == entries.size());
  writer.Key("status"); writer.String("pass");
  writer.Key("offset"); writer.Uint(0);
  writer.Key("total"); writer.Uint64(entries.size());
  writer.Key("outputs"); writer.StartArray();
  size_t index = 0;
  for (const auto &entry : entries) {
    check(entry.m_internal_output_index <= std::numeric_limits<uint32_t>::max() &&
          entry.m_additional_tx_keys.size() <= 16 &&
          (entry.m_additional_tx_keys.empty() || entry.m_internal_output_index < entry.m_additional_tx_keys.size()));
    writer.StartObject();
    writer.Key("transfer_index"); writer.Uint64(index++);
    writer.Key("amount"); writer.Uint64(entry.m_amount);
    writer.Key("global_index"); writer.Uint64(entry.m_global_output_index);
    writer.Key("out_key"); output_key(writer, entry.m_pubkey);
    writer.Key("tx_public_key"); output_key(writer, entry.m_tx_pubkey);
    writer.Key("additional_tx_public_keys"); writer.StartArray();
    for (const auto &key : entry.m_additional_tx_keys) output_key(writer, key);
    writer.EndArray();
    writer.Key("output_index"); writer.Uint64(entry.m_internal_output_index);
    writer.Key("subaddress_major"); writer.Uint(entry.m_subaddr_index_major);
    writer.Key("subaddress_minor"); writer.Uint(entry.m_subaddr_index_minor);
    writer.EndObject();
  }
  writer.EndArray();
}

void run() {
  check(std::strcmp(MONERO_VERSION, "0.18.5.4") == 0);
  Wallet wallet(cryptonote::MAINNET, 1, true);
  bool opened = false;
  for (;;) {
    Line line;
    std::cin.getline(line.bytes.data(), line.bytes.size());
    if (std::cin.eof() && !std::cin.gcount()) return;
    check(std::cin.good() && std::cin.gcount() > 1 &&
          !std::memchr(line.bytes.data(), 0, static_cast<size_t>(std::cin.gcount() - 1)));
    rapidjson::Document input;
    check(!input.ParseInsitu<rapidjson::kParseValidateEncodingFlag>(line.bytes.data()).HasParseError() && input.IsObject());
    const auto cmd = field(input, "cmd");
    rapidjson::StringBuffer buffer;
    Writer reply(buffer);
    reply.StartObject();
    if (cmd == "quit" && input.MemberCount() == 1) return;
    if (!opened) {
      check(cmd == "open");
      open_watch(wallet, input);
      opened = true;
      reply.Key("watchOnly"); reply.Bool(true);
      reply.Key("canSend"); reply.Bool(false);
    } else {
      check(input.MemberCount() == 1 && wallet.watch_only());
      if (cmd == "refresh") {
        chain_height(wallet);
        uint64_t fetched = 0;
        bool received = false;
        wallet.refresh(false, 0, fetched, received, false, true, 256);
        reply.Key("walletHeight"); reply.Uint64(wallet.get_blockchain_current_height());
        reply.Key("daemonHeight"); reply.Uint64(chain_height(wallet));
        // No device key images in this lab. The received sum is not spendable balance.
        reply.Key("observedAtomic"); reply.String(std::to_string(wallet.balance(0, false)).c_str());
        reply.Key("canSend"); reply.Bool(false);
      } else {
        check(cmd == "outputs" && wallet.get_blockchain_current_height() == chain_height(wallet));
        export_outputs(wallet, reply);
      }
    }
    reply.EndObject();
    check(buffer.GetSize() <= 65536);
    std::cout << buffer.GetString() << std::endl;
  }
}
} // namespace

int main(int argc, char **) {
  el::Configurations logging;
  logging.setToDefault();
  logging.setGlobally(el::ConfigurationType::Enabled, "false");
  logging.setGlobally(el::ConfigurationType::ToFile, "false");
  logging.setGlobally(el::ConfigurationType::ToStandardOutput, "false");
  el::Loggers::setDefaultConfigurations(logging, true);
  el::Loggers::reconfigureAllLoggers(logging);
  try {
    check(argc == 1);
    run();
    return 0;
  } catch (...) {
    std::cout << "{\"error\":\"local watch refused\"}" << std::endl;
    return 1;
  }
}
