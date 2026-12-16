require 'erb'

title = 'Word sorter'
action = 'Sort words'
page = ERB.new(File.read(File.join(__dir__, 'page.erb')))
File.write(ARGV.fetch(0), page.result(binding))
