import ast, pathlib, unittest, json
source=pathlib.Path(__file__).with_name('server.py').read_text(encoding='utf8')
class Routing(unittest.TestCase):
 def setUp(self):
  chosen={'bbs_headers','_paths','create_verification','verify_verification'}
  tree=ast.Module(body=[n for n in ast.parse(source).body if isinstance(n,ast.FunctionDef) and n.name in chosen or isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='CHALLENGE_GAME' for t in n.targets)],type_ignores=[])
  self.calls=[]
  class Response:
   def json(self):return {'retcode':0,'data':{'gt':'test','challenge':'test'}}
  class HTTP:
   def get(_,url,**kw):self.calls.append((url,kw));return Response()
   def post(_,url,**kw):self.calls.append((url,kw));return Response()
  self.env={'APP_VERSION':'test','CLIENT_TYPE':'5','DEVICE_ID':'default-id','DEVICE_FP':'default-fp','UA':'test','httpx':HTTP(),'json':json,'bbs_ds':lambda *a:'test-ds'}
  exec(compile(tree,'server.py','exec'),self.env)
 def test_hyg_headers_and_query(self):
  self.env['create_verification']('test-cookie','caller-id','caller-fp','5','hyg')
  url,kw=self.calls[0];self.assertIn('gids=10',url);self.assertEqual(kw['headers']['x-rpc-challenge_game'],'10');self.assertEqual(kw['headers']['x-rpc-device_id'],'caller-id');self.assertEqual(kw['headers']['x-rpc-device_fp'],'caller-fp')
 def test_bh3_all_routes(self):
  self.env['create_verification']('test-cookie','caller-id','caller-fp','5','bh3')
  url,kw=self.calls[0];self.assertIn('gids=1',url);self.assertEqual(kw['headers']['x-rpc-challenge_game'],'1');self.assertEqual(kw['headers']['x-rpc-device_id'],'caller-id')
  self.env['verify_verification']('test','challenge','validate','seccode','caller-id','caller-fp','5','bh3')
  url,kw=self.calls[1];self.assertIn('/misc/wapi/verifyVerfication',url);self.assertEqual(kw['headers']['x-rpc-challenge_game'],'1');self.assertEqual(kw['headers']['x-rpc-device_fp'],'caller-fp')
  self.env['create_verification']('test',client_type='2',game='bh3');url,kw=self.calls[2];self.assertIn('/misc/api/createVerification?is_high=false',url);self.assertEqual(kw['headers']['x-rpc-challenge_game'],'1')
 def test_hyg_app_paths(self):
  self.env['create_verification']('test',client_type='2',game='hyg');url,kw=self.calls[0];self.assertIn('/misc/api/createVerification?is_high=false',url);self.assertEqual(kw['headers']['x-rpc-challenge_game'],'10')
 def test_verify_same_identity(self):
  self.env['verify_verification']('test','challenge','validate','seccode','id','fp','5','hyg');url,kw=self.calls[0];self.assertIn('/misc/wapi/verifyVerfication',url);self.assertEqual(kw['headers']['x-rpc-challenge_game'],'10');self.assertEqual(kw['headers']['x-rpc-device_fp'],'fp');self.assertEqual(json.loads(kw['content'])['geetest_challenge'],'challenge')
 def test_existing_games_unchanged(self):
  for game,value in [('gs',None),('sr','6'),('zzz','8')]:
   self.assertEqual(self.env['bbs_headers']('test',game=game).get('x-rpc-challenge_game'),value);self.assertEqual(self.env['_paths']('5',game)[1],'gids=2&is_high=false')
 def test_v4_not_falsely_advertised(self):
  self.assertIn("'geetest_v4': False",source)
if __name__=='__main__':unittest.main()
