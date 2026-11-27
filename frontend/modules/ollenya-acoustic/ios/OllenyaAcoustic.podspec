Pod::Spec.new do |s|
  s.name           = 'OllenyaAcoustic'
  s.version        = '1.0.0'
  s.summary        = 'Ollenya local acoustic feature extraction (pitch/energy/rhythm). No audio uploaded.'
  s.license        = { :type => 'Proprietary' }
  s.author         = 'Ollenya'
  s.homepage       = 'https://ollenya.app'
  s.platforms      = { :ios => '13.4' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.swift_version  = '5.9'
  s.source_files   = '**/*.{h,m,swift}'
  s.public_header_files = '**/*.h'
end
