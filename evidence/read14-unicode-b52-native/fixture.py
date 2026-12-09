from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit,parse_qs,unquote
import json
uid='z6MkiuuZ37z7NE6RKUMCUHVV3sVLw4A8s5ZUZwuEgMvZED53'; v='bafyreihz35ovqpimzth2l2pbqzclhnvlvsqsnia2ntedawqsmutyi6b2su'
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  u=urlsplit(self.path); q=parse_qs(u.query); key=unquote(q.get('id',[''])[0]); name='Unicode bookmark fixture'; text='Same Unicode passage'; path='/café'; doc={'account':uid,'path':path,'version':v,'metadata':{'name':name},'authors':[],'content':[{'block':{'id':'fixture','type':'Paragraph','text':text}}]}
  if u.path=='/hm/api/config': data={'registeredAccountUid':uid}
  elif u.path=='/api/Resource': data={'json':{'type':'document','document':doc} if key.split('?')[0]=='hm://'+uid+path else {'type':'not-found'}}
  else: data={'json':{'results':[]}}
  b=json.dumps(data).encode(); self.send_response(200); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
ThreadingHTTPServer(('127.0.0.1',49314),Handler).serve_forever()
