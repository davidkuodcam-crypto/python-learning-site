"""Python final. Only FastAPI accesses Firestore. No client database permissions needed."""
import hashlib, hmac, json, os, re, secrets, time
from functools import lru_cache
from pathlib import Path
from fastapi import FastAPI, Request, Response, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from google.cloud import firestore
from google.oauth2 import service_account
from google.api_core.exceptions import GoogleAPICallError
from pydantic import BaseModel, Field, StrictInt

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
raw = (Path(__file__).resolve().parents[1] / 'final.html').read_text('utf8')
BANK = json.JSONDecoder().raw_decode(raw.split('const questions=', 1)[1])[0]
assert len(BANK)==200 and all(len(o)==4 and a in range(4) for _,o,a,_ in BANK)
TTL = 6 * 3600
rng = secrets.SystemRandom()

def require(ok, msg, code=400):
    if not ok:
        raise HTTPException(code, msg)

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def hashed(pw, salt=None):
    salt = salt or secrets.token_hex(16)
    return salt + ':' + hashlib.pbkdf2_hmac('sha256', pw.encode(), bytes.fromhex(salt), 600000).hex()

def matches(pw, value):
    return hmac.compare_digest(hashed(pw, value.split(':')[0]), value)

@lru_cache
def database():
    key = os.getenv('FIREBASE_SERVICE_ACCOUNT')
    require(key and os.getenv('EXAM_DEFAULT_HASH') and os.getenv('EXAM_SETUP_HASH'),
            '考試資料庫尚未連線，請先使用講義題庫練習。',503)
    creds = service_account.Credentials.from_service_account_info(json.loads(key))
    require(creds.project_id=='wenzao-python-exam','考試資料庫專案不符',503)
    return firestore.Client(project=creds.project_id, credentials=creds)

def atomic(db, fn):
    return firestore.transactional(fn)(db.transaction())

def account(uid, name):
    return dict(uid=uid, name=name, initial=True, password=os.environ['EXAM_DEFAULT_HASH'],
                best=None, count=0, active='', failures=0, until=0, session='', expires=0)

@lru_cache
def initialize():
    db=database()
    ctrl=db.collection('examConfig').document('class115')
    if ctrl.get().exists:
        return True
    roster=json.loads(os.getenv('EXAM_ROSTER','{}'))
    require(len(roster)==69 and all(re.fullmatch('[0-9]{10}',k) and v for k,v in roster.items()),
            '名單尚未完成核對',503)
    def seed(tx):
        if ctrl.get(transaction=tx).exists:
            return
        for uid,name in {**roster,'admin':'課程管理員'}.items():
            tx.create(db.collection('examUsers').document(uid),account(uid,name))
        tx.create(ctrl,{'size':len(roster),'created':int(time.time())})
    atomic(db,seed)
    return True

class Form(BaseModel):
    action: str = Field(max_length=20)
    uid: str = Field('',max_length=32)
    name: str = Field('',max_length=50)
    password: str = Field('',max_length=100)
    new: str = Field('',max_length=100)
    setup: str = Field('',max_length=100)
    paper: str = Field('',max_length=64)
    answers: list[StrictInt] = Field(default_factory=list,max_length=50)
    exits: StrictInt = Field(0,ge=0,le=1000000)

def public(u):
    return {k:u[k] for k in ('uid','name','best','count','initial','active')}

def summary(p):
    return {k:p[k] for k in ('paper','start','end','score','state','exits')}

def view(p):
    return {**summary(p),'questions':p['questions'],'answers':p['answers'],
            'key':p['key'] if p['state']!='active' else None}

def generate():
    # Keep the 200 source entries, treating reordered identical options as one item.
    unique={}
    for i in rng.sample(range(len(BANK)),len(BANK)):
        t,opts,_,_=BANK[i]
        unique.setdefault((t,tuple(sorted(opts))),i)
        if len(unique)==50:
            break
    ids=list(unique.values())
    questions,key=[],[]
    for i in ids:
        title,opts,a,why=BANK[i]
        order=rng.sample(range(4),4)
        questions.append(dict(title=title,options=[opts[j] for j in order]))
        key.append(dict(correct=order.index(a),why=why))
    return dict(paper=digest(json.dumps(sorted(unique),ensure_ascii=False)),questions=questions,key=key,
                answers=[-1]*50,state='active',start=int(time.time()),end=None,score=None,exits=0)

@app.exception_handler(RequestValidationError)
def invalid(request,exc):
    return JSONResponse({'detail':'欄位格式不正確'},422)

@app.exception_handler(GoogleAPICallError)
def unavailable(request,exc):
    return JSONResponse({'detail':'資料庫暫時無法使用，請稍後重試。'},503)

@app.middleware('http')
async def protect(request,call_next):
    response=await call_next(request)
    response.headers['Cache-Control']='private, no-store'
    return response

@app.get('/api/main')
def ready(response: Response):
    # No roster, secrets or student results are returned by this check.
    initialize()
    return {'ready':True,'questions':len(BANK)}

@app.post('/api/main')
@app.post('/')
def exam(f:Form, request:Request, response:Response):
    require(request.headers.get('x-exam')=='1','請從考試入口操作',403)
    db=database()
    initialize()
    users=db.collection('examUsers')
    action=f.action
    now=int(time.time())
    cookie=request.cookies.get('exam','')
    uid,_,token=cookie.partition('.')
    if action=='login':
        uid=f.uid.strip()
    require(re.fullmatch(r'[a-zA-Z0-9_-]{1,32}',uid),'請重新登入',401)
    ref=users.document(uid)
    def session(tx):
        u=ref.get(transaction=tx).to_dict()
        require(u and token and u['expires']>now and hmac.compare_digest(u['session'],digest(token)),
                '登入已逾時，請重新登入',401)
        return u
    def rotate(tx,u):
        fresh=secrets.token_urlsafe(32)
        tx.update(ref,dict(session=digest(fresh),expires=now+TTL,failures=0,until=0))
        response.set_cookie('exam',uid+'.'+fresh,max_age=TTL,httponly=True,secure=True,samesite='strict',path='/api')
        if uid!='admin':
            response.set_cookie('exam_lock','1',max_age=TTL,secure=True,samesite='lax',path='/')
        else:
            response.delete_cookie('exam_lock',path='/')
        return public(u)
    def transaction(tx):
        if action=='login':
            require(bool(f.password),'請輸入密碼')
            u=ref.get(transaction=tx).to_dict()
            require(u and now>=u['until'],'帳號或密碼不正確，連續錯誤請稍後再試',401)
            ok=matches(f.password,u['password'])
            if uid=='admin' and u['initial']:
                ok=ok and hmac.compare_digest(digest(f.setup),os.environ['EXAM_SETUP_HASH'])
            if not ok:
                n=u['failures']+1
                tx.update(ref,dict(failures=n%5,until=now+300 if n>=5 else 0))
                return None
            return rotate(tx,u)
        u=session(tx)
        if action=='me':
            return public(u)
        if action=='logout':
            require(not u['active'],'請先交卷或放棄本次考試，才能登出',409)
            response.delete_cookie('exam_lock',path='/')
            tx.update(ref,dict(session='',expires=0))
            response.delete_cookie('exam',path='/api')
            return {}
        if action=='password':
            require(matches(f.password,u['password']),'原密碼錯誤')
            require(len(f.new.strip())>=8 and len(f.new.encode())<=72 and f.new!=f.password
                    and not matches(f.new,os.environ['EXAM_DEFAULT_HASH']),'請使用不同於原密碼及預設密碼的新密碼，至少 8 字，最多 72 位元組')
            u['initial']=False
            tx.update(ref,dict(password=hashed(f.new),initial=False))
            return rotate(tx,u)
        require(not u['initial'],'請先變更密碼',403)
        admin=uid=='admin'
        if action=='create':
            require(admin,'限管理員',403)
            require(re.fullmatch('[a-zA-Z0-9_-]{1,32}',f.uid) and f.uid.lower()!='admin' and f.name.strip(),'請填寫有效帳號與姓名')
            target=users.document(f.uid)
            require(not target.get(transaction=tx).exists,'帳號已存在',409)
            tx.create(target,account(f.uid,f.name.strip()))
            return {'created':True}
        if action=='class':
            require(admin,'限管理員',403)
            return {'rows':[public(x.to_dict()) for x in users.stream(transaction=tx) if x.id!='admin']}
        if f.uid and f.uid!=uid:
            require(admin and re.fullmatch('[a-zA-Z0-9_-]{1,32}',f.uid),'無權查看',403)
        papers=users.document(f.uid or uid).collection('papers')
        if action=='history':
            return {'rows':[summary(x.to_dict()) for x in papers.order_by('start',direction='DESCENDING').select(
                ['paper','start','end','score','state','exits']).stream(transaction=tx)]}
        if action=='start':
            require(not admin,'請以學生身分應試',403)
            if u['active']:
                return view(papers.document(u['active']).get(transaction=tx).to_dict())
            for _ in range(10):
                p=generate()
                doc=papers.document(p['paper'])
                if not doc.get(transaction=tx).exists:
                    tx.create(doc,p)
                    tx.update(ref,{'active':p['paper']})
                    return view(p)
            raise HTTPException(409,'請重新抽題')
        require(re.fullmatch('[a-f0-9]{64}',f.paper),'無效試卷')
        doc=papers.document(f.paper)
        p=doc.get(transaction=tx).to_dict()
        require(p,'找不到試卷',404)
        if action=='review':
            require(admin or not u['active'],'作答中不可查閱歷史答案',409)
            require(admin or p['state']!='active','請繼續作答',409)
            return view(p)
        require(not admin and u['active']==f.paper and p['state']=='active','此試卷已結束，無法重交',409)
        require(action in ('save','submit','abandon') and len(f.answers)==50 and all(-1<=i<=3 for i in f.answers),'作答格式錯誤')
        change=dict(answers=f.answers,exits=max(p['exits'],f.exits))
        if action!='save':
            update={'active':''}
            change.update(state='submitted' if action=='submit' else 'abandoned',end=now)
            if action=='submit':
                score=2*sum(i==k['correct'] for i,k in zip(f.answers,p['key']))
                change['score']=score
                update.update(best=max(score,u['best'] or 0),count=u['count']+1)
            tx.update(ref,update)
        tx.update(doc,change)
        return view({**p,**change}) if action!='save' else {'saved':True}
    result=atomic(db,transaction)
    require(result is not None,'帳號、密碼或啟用碼錯誤，連續錯誤請稍後再試',401)
    return result
