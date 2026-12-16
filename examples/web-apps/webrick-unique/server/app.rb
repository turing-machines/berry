require 'webrick'

server = WEBrick::HTTPServer.new(BindAddress: '127.0.0.1', Port: Integer(ENV.fetch('PORT', '0')), AccessLog: [])
server.mount_proc('/') do |req, res|
  case req.path
  when '/'
    res.set_redirect(WEBrick::HTTPStatus::TemporaryRedirect, '/api/unique')
  when '/api/unique'
    res['Content-Type'] = 'text/html; charset=utf-8'
    res.body = File.read('index.html')
  when '/action.js'
    res['Content-Type'] = 'text/javascript'
    res.body = File.read('action.js')
  else
    res.status = 404
  end
end
trap('TERM') { server.shutdown }

server.start
