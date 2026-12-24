#!/usr/bin/env ruby
# Solstice Traffic helper: non-invasively attaches `routing-mark: 356` (0x164)
# to proxy outbound nodes so nftables accurately separates Mihomo PROXY vs DIRECT
# traffic without double-counting TUN/mixed interfaces.

require 'yaml'
require 'date'

cfg_path = ARGV[0]
exit 0 unless cfg_path && File.file?(cfg_path)

MARK = 356
real_path = File.realpath(cfg_path)

def safe_load_yaml(str)
  if YAML.respond_to?(:safe_load)
    begin
      YAML.safe_load(str, permitted_classes: [Date, Time, Symbol], aliases: true)
    rescue ArgumentError
      YAML.safe_load(str, [Date, Time, Symbol], [], true)
    end
  else
    YAML.load(str)
  end
end

begin
  data = safe_load_yaml(File.read(real_path))
rescue StandardError
  exit 0
end
exit 0 unless data.is_a?(Hash)

# Never override a non-zero user-configured global routing-mark
existing_global = data['routing-mark'].to_i
exit 0 if existing_global > 0 && existing_global != MARK

changed = false

SKIP_TYPES = %w[direct reject reject-drop pass compatible].freeze

if data['proxies'].is_a?(Array)
  data['proxies'].each do |p|
    next unless p.is_a?(Hash)
    next if SKIP_TYPES.include?(p['type'].to_s.downcase)
    next if p['routing-mark'].to_i > 0
    p['routing-mark'] = MARK
    changed = true
  end
end

if data['proxy-providers'].is_a?(Hash)
  data['proxy-providers'].each_value do |prov|
    next unless prov.is_a?(Hash)
    ov = (prov['override'] ||= {})
    next unless ov.is_a?(Hash)
    next if ov['routing-mark'].to_i > 0
    ov['routing-mark'] = MARK
    changed = true
  end
end

if changed
  tmp = "#{real_path}.solstice.#{$$}.tmp"
  orig_mode = File.stat(real_path).mode & 0o7777
  begin
    File.open(tmp, 'w', orig_mode) do |f|
      f.write(YAML.dump(data))
      f.flush
      f.fsync
    end
    File.chmod(orig_mode, tmp)
    File.rename(tmp, real_path)
  rescue StandardError
    File.delete(tmp) if File.exist?(tmp)
    exit 0
  end
end
