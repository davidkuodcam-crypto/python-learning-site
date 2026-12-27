"""Python final. Only FastAPI accesses Firestore. No client database permissions needed."""
import hashlib, hmac, json, os, re, secrets, time
from functools import lru_cache
from pathlib import Path
from fastapi import FastAPI, Request, Response, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from google.cloud import firestore
from google.auth.credentials import Credentials
import datetime, requests
from google.api_core.exceptions import GoogleAPICallError, FailedPrecondition, AlreadyExists, Aborted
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

PROJECT = 'wenzao-python-exam'

class ExamIdentity(Credentials):
    """Only the backend uses this identity. Firestore rules also check its UID."""
    def refresh(self, request):
        config=json.loads(os.environ['EXAM_FIREBASE_AUTH'])
        payload=dict(email=config['email'],password=config['password'],returnSecureToken=True)
        try:
            r=requests.post('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword',
                            params={'key':config['key']},json=payload,timeout=10)
            obj=r.json()
        except (requests.RequestException, ValueError):
            raise HTTPException(503,'驗證服務暫時無法連線') from None
        require(r.ok and obj.get('localId')==os.environ['EXAM_BACKEND_UID'],'考試後端身分驗證失敗',503)
        self.token=obj['idToken']
        self.expiry=datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)+datetime.timedelta(seconds=int(obj['expiresIn'])-120)

@lru_cache
def database():
    require(all(os.getenv(k) for k in ('EXAM_FIREBASE_AUTH','EXAM_BACKEND_UID','EXAM_DEFAULT_HASH','EXAM_STUDENT_HASH')),
            '考試資料庫尚未連線，請先使用講義題庫練習。',503)
    creds=ExamIdentity()
    creds.refresh(None)
    return firestore.Client(project=PROJECT,credentials=creds)

def atomic(db, fn):
    # Firebase ID tokens use client security rules. Commit all changes together
    # with a version check on every modified document, retrying stale reads.
    for _ in range(4):
        tx=Changes(db)
        try:
            result=fn(tx)
            tx.commit()
            return result
        except (FailedPrecondition,AlreadyExists,Aborted):
            time.sleep(rng.uniform(.025,.12))
    raise HTTPException(409,'資料已變動，請更新後重試')

class Changes:
    def __init__(self,db):
        self.db=db
        self.updates={}
        self.docs={}
        self.new={}
        self.closures={}
    def get(self,ref,field_paths=None):
        if ref.path not in self.docs:
            self.docs[ref.path]=ref.get(field_paths=field_paths) if field_paths else ref.get()
        return self.docs[ref.path]
    def close_paper(self,ref,now):
        # The user version guards against simultaneous submission. Merge only
        # the final status so autosaves do not delay closing the whole class.
        self.closures[ref]=dict(state='closed',end=now)
    def scan(self,collection):
        for snapshot in collection.stream():
            self.docs.setdefault(snapshot.reference.path,snapshot)
            yield self.get(snapshot.reference)
    def create(self,ref,values):
        self.new[ref]=values
    def update(self,ref,values):
        self.updates.setdefault(ref,{}).update(values)
    def commit(self):
        if not self.new and not self.updates and not self.closures:
            return
        batch=self.db.batch()
        for ref,v in self.new.items():
            batch.create(ref,v)
        for ref,v in self.updates.items():
            prior=self.docs[ref.path].update_time
            batch.update(ref,v,option=self.db.write_option(last_update_time=prior))
        for ref,v in self.closures.items():
            batch.update(ref,v)
        batch.commit()

def login_hash(u):
    # Existing student accounts use the current class default only until they opt out.
    if u['uid']!='admin' and u['initial']:
        return os.environ['EXAM_STUDENT_HASH']
    return u['password']

def account(uid, name):
    return dict(uid=uid, name=name, initial=True, password=os.environ['EXAM_DEFAULT_HASH' if uid=='admin' else 'EXAM_STUDENT_HASH'],
                best=None, count=0, scores=[], enabled=False, active='', failures=0, until=0, session='', expires=0)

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
        if tx.get(ctrl).exists:
            return
        for uid,name in {**roster,'admin':'課程管理員'}.items():
            tx.create(db.collection('examUsers').document(uid),account(uid,name))
        tx.create(ctrl,{'size':len(roster),'created':int(time.time())})
    atomic(db,seed)
    return True

@lru_cache
def ensure_test_student():
    db=database()
    ref=db.collection('examUsers').document('test')
    def seed(tx):
        current=tx.get(ref)
        if current.exists:
            u=current.to_dict()
            if u.get('practice') is not True or u.get('uid')!='test':
                return False
            # One-time recovery for the original practice login. Keep all papers
            # and respect any password chosen after this migration.
            if not u.get('practiceLoginV2'):
                tx.update(ref,dict(practiceLoginV2=True,initial=True,
                                   password=os.environ['EXAM_STUDENT_HASH'],
                                   failures=0,until=0,session='',expires=0))
            return True
        user=account('test','測試學生')
        user.update(practice=True,practiceLoginV2=True)
        tx.create(ref,user)
        return True
    require(atomic(db,seed),'測試帳號名稱已使用',409)
    return True

class Form(BaseModel):
    action: str = Field(max_length=20)
    drill: bool = False
    uid: str = Field('',max_length=32)
    name: str = Field('',max_length=50)
    password: str = Field('',max_length=100)
    new: str = Field('',max_length=100)
    paper: str = Field('',max_length=64)
    answers: list[StrictInt] = Field(default_factory=list,max_length=50)
    exits: StrictInt = Field(0,ge=0,le=1000000)

def public(u):
    return {**{k:u[k] for k in ('uid','name','best','count','active')}, 'initial':False,'enabled':u.get('enabled',False)}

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
    return JSONResponse({'detail':'資料庫暫時無法使用，請稍後重試。','code':type(exc).__name__},503)

@app.middleware('http')
async def protect(request,call_next):
    response=await call_next(request)
    response.headers['Cache-Control']='private, no-store'
    return response

@lru_cache
def verify_roster():
    records={d.id:d.to_dict() for d in database().collection('examUsers').stream()}
    test=records.get('test',{})
    if not test.get('practice') or test.get('uid')!='test':
        return False
    if not os.getenv('EXAM_STUDENT_HASH') or any(login_hash(row)!=os.environ['EXAM_STUDENT_HASH'] for row in records.values() if row['uid']!='admin' and row['initial']):
        return False
    roster=json.loads(os.environ['EXAM_ROSTER'])
    return len(roster)==69 and 'admin' in records and all(records.get(k,{}).get("name")==v for k,v in roster.items())

@app.get('/api/main')
def ready(response: Response):
    # No roster, secrets or student results are returned by this check.
    try:
        initialize()
        ensure_test_student()
        valid=verify_roster()
    except HTTPException:
        raise
    except Exception as exc:
        return JSONResponse({'code':type(exc).__name__,'detail':'正在核對考試資料，請稍後再試。'},503)
    require(valid,'帳號核對未完成',503)
    return {'ready':True,'questions':len(BANK),'practiceReady':True}

@app.post('/api/main')
@app.post('/')
def exam(f:Form, request:Request, response:Response):
    require(request.headers.get('x-exam')=='1','請從考試入口操作',403)
    if f.action=='me' and not request.cookies.get('exam'):
        raise HTTPException(401,'請重新登入')
    db=database()
    initialize()
    users=db.collection('examUsers')
    action=f.action
    now=int(time.time())
    cookie=request.cookies.get('exam','')
    uid,_,token=cookie.partition('.')
    if action=='login':
        uid=f.uid.strip()
        if uid=='test':
            ensure_test_student()
    require(re.fullmatch(r'[a-zA-Z0-9_-]{1,32}',uid),'請重新登入',401)
    ref=users.document(uid)
    def session(tx):
        u=tx.get(ref).to_dict()
        require(u and token and u['expires']>now and hmac.compare_digest(u['session'],digest(token)),
                '登入已逾時，請重新登入',401)
        return u
    def expire_legacy(tx,u):
        if u.get('active') and 'enabled' not in u:
            tx.close_paper(ref.collection('papers').document(u['active']),now)
            tx.update(ref,dict(active='',enabled=False))
            u.update(active='',enabled=False)
    def own_profile(u):
        data=public(u)
        if uid!='admin':
            data['drill']={k:u.get('drill',{}).get(k,v) for k,v in
                           dict(active='',count=0,best=None,total=0).items()}
            if data['enabled']:
                response.set_cookie('exam_lock','1',max_age=TTL,secure=True,samesite='lax',path='/')
            else:
                response.delete_cookie('exam_lock',path='/')
        return data
    def rotate(tx,u):
        expire_legacy(tx,u)
        fresh=secrets.token_urlsafe(32)
        tx.update(ref,dict(session=digest(fresh),expires=now+TTL,failures=0,until=0))
        response.set_cookie('exam',uid+'.'+fresh,max_age=TTL,httponly=True,secure=True,samesite='strict',path='/api')
        if uid=='admin':
            response.delete_cookie('exam_lock',path='/')
        return own_profile(u)
    def transaction(tx):
        if action=='login':
            require(bool(f.password),'請輸入密碼')
            u=tx.get(ref).to_dict()
            require(u,'帳號或密碼不正確',401)
            if now<u['until']:
                raise HTTPException(429,f"登入暫時鎖定，請於 {u['until']-now} 秒後再試")
            ok=matches(f.password,login_hash(u))
            if not ok:
                n=u['failures']+1
                tx.update(ref,dict(failures=n%5,until=now+300 if n>=5 else 0))
                return None
            if uid!='admin' and u['initial'] and u['password']!=login_hash(u):
                tx.update(ref,dict(password=login_hash(u)))
            return rotate(tx,u)
        u=session(tx)
        if action=='me':
            expire_legacy(tx,u)
            return own_profile(u)
        if action=='logout':
            require(not u['active'] or not u.get('enabled'),'請先交卷或放棄本次考試，才能登出',409)
            response.delete_cookie('exam_lock',path='/')
            tx.update(ref,dict(session='',expires=0))
            response.delete_cookie('exam',path='/api')
            return {}
        if action=='password':
            require(matches(f.password,login_hash(u)),'原密碼錯誤')
            require(len(f.new.strip())>=8 and len(f.new.encode())<=72 and f.new!=f.password
                    and not matches(f.new,os.environ['EXAM_DEFAULT_HASH' if uid=='admin' else 'EXAM_STUDENT_HASH']),'請使用不同於原密碼及預設密碼的新密碼，至少 8 字，最多 72 位元組')
            u['initial']=False
            tx.update(ref,dict(password=hashed(f.new),initial=False))
            return rotate(tx,u)
        admin=uid=='admin'
        if action in ('open','close'):
            require(admin,'限管理員',403)
            enabled=action=='open'
            # One atomic batch. Each save/submit also depends on its own user
            # version, so a racing submission cannot commit after closure.
            if enabled!=u.get('enabled',False):
                tx.update(ref,{'enabled':enabled})
                for snap in tx.scan(users):
                    if snap.id=='admin':
                        continue
                    student=users.document(snap.id)
                    row=snap.to_dict()
                    if row['active']:
                        current=student.collection('papers').document(row['active'])
                        tx.close_paper(current,now)
                    tx.update(student,dict(enabled=enabled,active=''))
            return {'enabled':enabled}
        if action=='create':
            require(admin,'限管理員',403)
            require(re.fullmatch('[a-zA-Z0-9_-]{1,32}',f.uid) and f.uid.lower() not in ('admin','test') and f.name.strip(),'請填寫有效帳號與姓名')
            target=users.document(f.uid)
            require(not tx.get(target).exists,'帳號已存在',409)
            # Serialize account creation against class-wide toggles.
            tx.update(ref,{'rosterVersion':secrets.token_hex(8)})
            tx.create(target,{**account(f.uid,f.name.strip()),'enabled':u.get('enabled',False)})
            return {'created':True}
        def scores(row):
            if len(row.get('scores',[]))==row['count']:
                return row.get('scores',[])
            prior=users.document(row['uid']).collection('papers').select(['state','score','end']).stream()
            completed=[d.to_dict() for d in prior if not d.id.startswith('drill_') and d.to_dict()['state']=='submitted']
            return [d['score'] for d in sorted(completed,key=lambda d:d['end'])]
        if action=='class':
            require(admin,'限管理員',403)
            rows=[x.to_dict() for x in users.stream() if x.id!='admin']
            return {'enabled':u.get('enabled',False),'rows':[{**public(x),'scores':scores(x)} for x in rows if not x.get('practice')],
                    'practice':next((public(x) for x in rows if x.get('practice')),None)}
        if f.uid and f.uid!=uid:
            require(admin and re.fullmatch('[a-zA-Z0-9_-]{1,32}',f.uid),'無權查看',403)
        papers=users.document(f.uid or uid).collection('papers')
        # Legacy formal papers have a 'start' field and a bare digest ID.
        # Practice uses a separate ID namespace and a distinct ordering field.
        drill=f.drill
        if drill:
            require(not admin and (not f.uid or f.uid==uid),'僅限學生本人查看練習',403)
            require(not u.get('enabled',False),'正式考試期間暫停練習',423)
        prefix='drill_' if drill else ''
        progress=u.get('drill',{}) if drill else u
        active=progress.get('active','')
        def read_paper(snapshot):
            data=snapshot.to_dict()
            require(data and bool(data.get('drill'))==drill,'找不到試卷',404)
            if drill:
                data['start']=data['drillStart']
            return data
        def put_progress(values):
            tx.update(ref,{'drill':{**progress,**values}} if drill else values)
        if action=='history':
            field='drillStart' if drill else 'start'
            # The list only renders a summary. Review still loads the full paper.
            fields=['paper',field,'end','score','state','exits','drill']
            stream=papers.select(fields).order_by(field,direction='DESCENDING').stream()
            return {'rows':[summary(read_paper(x)) for x in stream if x.id.startswith('drill_')==drill]}
        if action in ('start','save','submit','abandon') and not drill:
            require(not admin and u.get('enabled',False),'考試已關閉，未交卷的試卷不計分。',423)
        if action=='start':
            require(not admin,'請以學生身分應試',403)
            if active:
                return view(read_paper(tx.get(papers.document(prefix+active))))
            for _ in range(10):
                p=generate()
                doc=papers.document(prefix+p['paper'])
                if not tx.get(doc).exists:
                    stored=p.copy()
                    if drill:
                        stored['drill']=True
                        stored['drillStart']=stored.pop('start')
                    tx.create(doc,stored)
                    put_progress({'active':p['paper']})
                    return view(p)
            raise HTTPException(409,'請重新抽題')
        require(re.fullmatch('[a-f0-9]{64}',f.paper),'無效試卷')
        doc=papers.document(prefix+f.paper)
        # Autosave validates the paper and uses the same snapshot update_time
        # for the write precondition, without fetching questions or answer keys.
        fields=['state','exits','drill','drillStart'] if action=='save' else None
        p=read_paper(tx.get(doc,field_paths=fields))
        if action=='review':
            require(admin or not u.get('enabled'),'正式考試期間不可查閱歷史答案',403)
            require(admin or p['state']!='active','請繼續作答',409)
            return view(p)
        require(not admin and active==f.paper and p['state']=='active','此試卷已結束，無法重交',409)
        require(action in ('save','submit','abandon') and len(f.answers)==50 and all(-1<=i<=3 for i in f.answers),'作答格式錯誤')
        change=dict(answers=f.answers,exits=max(p['exits'],f.exits))
        if action!='save':
            update={'active':''}
            change.update(state='submitted' if action=='submit' else 'abandoned',end=now)
            if action=='submit':
                score=2*sum(i==k['correct'] for i,k in zip(f.answers,p['key']))
                change['score']=score
                update.update(best=max(score,progress.get('best') or 0),count=progress.get('count',0)+1)
                if drill:
                    update['total']=progress.get('total',0)+score
                else:
                    update['scores']=scores(u)+[score]
            put_progress(update)
        tx.update(doc,change)
        return view({**p,**change}) if action!='save' else {'saved':True}
    result=atomic(db,transaction)
    require(result is not None,'帳號或密碼錯誤，連續錯誤請稍後再試',401)
    return result
