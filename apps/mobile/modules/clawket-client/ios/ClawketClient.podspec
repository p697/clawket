require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name = 'ClawketClient'
  s.version = package['version']
  s.summary = package['description']
  s.license = package['license']
  s.author = package['author']
  s.homepage = package['homepage']
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { git: package['homepage'], tag: s.version.to_s }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  # Keep the folder intact. Flattening it breaks the page's relative language and picture URLs.
  s.resources = 'client'
  s.script_phase = {
    :name => 'Build Clawket phone page',
    :execution_position => :before_compile,
    :script => <<~SH
      set -e
      if [ -f "$PODS_ROOT/../.xcode.env" ]; then . "$PODS_ROOT/../.xcode.env"; fi
      if [ -f "$PODS_ROOT/../.xcode.env.local" ]; then . "$PODS_ROOT/../.xcode.env.local"; fi
      "${NODE_BINARY:-node}" "$PODS_TARGET_SRCROOT/../../../scripts/build-client.mjs" ios
    SH
  }
end
