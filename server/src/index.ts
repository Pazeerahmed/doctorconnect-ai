import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { z } from 'zod';
import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';

type Role = 'patient' | 'doctor';
type AI = { run: (model: string, input: unknown) => Promise<unknown> };
type AppEnv = {
  Bindings: { MONGODB_URI: string; JWT_SECRET: string; FRONTEND_URL?: string; AI?: AI };
  Variables: { userId: string; role: Role; client?: MongoClient };
};
const app = new Hono<AppEnv>();
const specialties = ['General Physician','Cardiologist','Dermatologist','Dentist','Pediatrician','Orthopedic','Neurologist','ENT Specialist','Gynecologist','Psychiatrist','Ophthalmologist'] as const;
const specialty = z.enum(specialties);
const roles = z.enum(['patient','doctor']);
const signupSchema = z.object({ name:z.string().trim().min(2).max(80), email:z.string().trim().email().transform(s=>s.toLowerCase()), password:z.string().min(8).max(72), role:roles });
const loginSchema = z.object({email:z.string().trim().email().transform(s=>s.toLowerCase()),password:z.string().min(1)});
const doctorSchema = z.object({specialty,city:z.string().trim().min(2).max(80),hospital:z.string().trim().min(2).max(120),experienceYears:z.number().int().min(0).max(70),fee:z.number().min(0).max(1000000),bio:z.string().trim().max(500),available:z.boolean()});
const appointmentSchema = z.object({doctorId:z.string(),dateTime:z.string().datetime({offset:true}),reason:z.string().trim().min(3).max(240)});
const updateAppointmentSchema = z.object({dateTime:z.string().datetime({offset:true}),reason:z.string().trim().min(3).max(240)});
const aiSchema = z.object({concern:z.string().trim().min(10).max(400)});
const future = (s:string) => new Date(s).getTime()>Date.now()+5*60*1000 && new Date(s).getTime()<Date.now()+180*86400000;
const oid = (s:string) => /^[a-f\d]{24}$/i.test(s)? new ObjectId(s):null;
const issue = (e:z.ZodError) => e.issues.map(x=>`${x.path.join('.')}: ${x.message}`).join('; ');
const parseBody = async (c:any) => {try {return await c.req.json()}catch {return null}};
const cleanUser = (u:any) => ({id:String(u._id),name:u.name,email:u.email,role:u.role});
const cleanDoctor = (d:any) => ({id:String(d._id),ownerId:String(d.ownerId),name:d.name,specialty:d.specialty,city:d.city,hospital:d.hospital,experienceYears:d.experienceYears,fee:d.fee,bio:d.bio,available:d.available,verified:false});
const cleanAppointment = (a:any) => ({id:String(a._id),doctorId:String(a.doctorId),patientId:String(a.patientId),doctorName:a.doctorName,patientName:a.patientName,dateTime:a.dateTime,reason:a.reason,status:a.status,createdAt:a.createdAt});
const key=(c:any)=>{if(!c.env.JWT_SECRET||c.env.JWT_SECRET.length<32)throw Error('JWT_SECRET must be at least 32 characters');return new TextEncoder().encode(c.env.JWT_SECRET)};

// Every invocation owns its MongoDB client; Workers may not reuse sockets across requests.
async function database(c:any): Promise<Db> {
  if(!c.env.MONGODB_URI) throw Error('MONGODB_URI is not configured');
  let client:MongoClient|undefined=c.get('client');
  if(!client) {
    client=new MongoClient(c.env.MONGODB_URI,{tls:true,serverSelectionTimeoutMS:30000});
    c.set('client',client);
    try { await client.connect(); } catch(e) {await client.close().catch(()=>{}); throw e;}
  }
  return client.db('doctorconnect');
}
app.use('*',cors({origin:(origin,c)=>['http://localhost:5173',c.env.FRONTEND_URL].includes(origin)?origin:'',allowHeaders:['Content-Type','Authorization'],allowMethods:['GET','POST','PUT','PATCH','DELETE','OPTIONS']}));
app.use('/api/*',async(c,next)=>{
  const origin=c.req.header('Origin');
  if(origin && !['http://localhost:5173',c.env.FRONTEND_URL].includes(origin))return c.json({error:'Origin not allowed'},403);
  try {await next()} finally {const client=c.get('client');if(client) await client.close().catch(()=>{});}
});
const auth = async(c:any,next:()=>Promise<void>)=>{
  const header=c.req.header('Authorization')||'';
  if(!header.startsWith('Bearer '))return c.json({error:'Login required'},401);
  try {const {payload}=await jwtVerify(header.slice(7),key(c));const checkedRole=roles.safeParse(payload.role);if(!payload.sub||!oid(payload.sub)||!checkedRole.success)return c.json({error:'Invalid session'},401);c.set('userId',payload.sub);c.set('role',checkedRole.data);}
  catch {return c.json({error:'Invalid or expired session'},401)}
  await next();
};
const requireRole=(role:Role)=>async(c:any,next:()=>Promise<void>)=> c.get('role')===role?next():c.json({error:`${role} account required`},403);
app.get('/',c=>c.json({service:'DoctorConnect AI',status:'ok'}));
app.get('/api/health',c=>c.json({status:'ok'}));
app.post('/api/auth/signup',async c=>{
  const p=signupSchema.safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  const users=(await database(c)).collection('users');
  if(await users.findOne({email:p.data.email}))return c.json({error:'Email already registered'},409);
  const passwordHash=await bcrypt.hash(p.data.password,10);
  try {const r=await users.insertOne({name:p.data.name,email:p.data.email,role:p.data.role,passwordHash,createdAt:new Date()});return c.json({id:String(r.insertedId),message:'Account created'},201);}
  catch(e:any){if(e?.code===11000)return c.json({error:'Email already registered'},409);throw e;}
});
app.post('/api/auth/login',async c=>{
  const p=loginSchema.safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  const u=await(await database(c)).collection('users').findOne({email:p.data.email});
  if(!u||!await bcrypt.compare(p.data.password,u.passwordHash))return c.json({error:'Invalid email or password'},401);
  const token=await new SignJWT({role:u.role}).setProtectedHeader({alg:'HS256'}).setSubject(String(u._id)).setIssuedAt().setExpirationTime('7d').sign(key(c));
  return c.json({token,user:cleanUser(u)});
});
app.get('/api/me',auth,async c=>{const u=await(await database(c)).collection('users').findOne({_id:new ObjectId(c.get('userId'))});return u?c.json({user:cleanUser(u)}):c.json({error:'User not found'},404)});

// Public doctor directory. Profiles are self-reported; verification is not implemented.
app.get('/api/doctors',async c=>{
  const q:any={};const city=c.req.query('city'),sp=c.req.query('specialty');
  if(city){if(city.length<2||city.length>80)return c.json({error:'Invalid city'},400);q.city={$regex:city.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),$options:'i'}}
  if(sp){if(!specialty.safeParse(sp).success)return c.json({error:'Invalid specialty'},400);q.specialty=sp}
  if(c.req.query('available')==='true')q.available=true;
  const docs=await(await database(c)).collection('doctors').find(q).sort({createdAt:-1}).limit(100).toArray();
  return c.json({doctors:docs.map(cleanDoctor)});
});
app.get('/api/doctors/:id',async c=>{const id=oid(c.req.param('id'));if(!id)return c.json({error:'Invalid doctor ID'},400);const doc=await(await database(c)).collection('doctors').findOne({_id:id});return doc?c.json({doctor:cleanDoctor(doc)}):c.json({error:'Doctor not found'},404)});
app.get('/api/me/doctor',auth,requireRole('doctor'),async c=>{const doc=await(await database(c)).collection('doctors').findOne({ownerId:new ObjectId(c.get('userId'))});return c.json({doctor:doc?cleanDoctor(doc):null})});
app.post('/api/me/doctor',auth,requireRole('doctor'),async c=>{
  const p=doctorSchema.safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  const db=await database(c),ownerId=new ObjectId(c.get('userId'));
  if(await db.collection('doctors').findOne({ownerId}))return c.json({error:'Profile exists. Use edit.'},409);
  const user=await db.collection('users').findOne({_id:ownerId});if(!user)return c.json({error:'User not found'},404);
  try {const doc={...p.data,ownerId,name:user.name,createdAt:new Date()};const r=await db.collection('doctors').insertOne(doc);return c.json({doctor:cleanDoctor({...doc,_id:r.insertedId})},201);}
  catch(e:any){if(e?.code===11000)return c.json({error:'Profile already exists'},409);throw e;}
});
app.put('/api/me/doctor',auth,requireRole('doctor'),async c=>{
  const p=doctorSchema.safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  const d=await(await database(c)).collection('doctors').findOneAndUpdate({ownerId:new ObjectId(c.get('userId'))},{$set:{...p.data,updatedAt:new Date()}},{returnDocument:'after'});
  return d?c.json({doctor:cleanDoctor(d)}):c.json({error:'Create your profile first'},404);
});
app.delete('/api/me/doctor',auth,requireRole('doctor'),async c=>{
  const db=await database(c),doc=await db.collection('doctors').findOne({ownerId:new ObjectId(c.get('userId'))});
  if(!doc)return c.json({error:'Profile not found'},404);
  const pending=await db.collection('appointments').countDocuments({doctorId:doc._id,status:{$in:['pending','confirmed']}});
  if(pending)return c.json({error:'Cancel or complete active appointments before deleting your profile'},409);
  await db.collection('doctors').deleteOne({_id:doc._id,ownerId:doc.ownerId});return c.json({message:'Doctor profile deleted'});
});

// Patient appointment CRUD and doctor status management.
app.post('/api/appointments',auth,requireRole('patient'),async c=>{
  const p=appointmentSchema.safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  const did=oid(p.data.doctorId);if(!did)return c.json({error:'Invalid doctor ID'},400);
  if(!future(p.data.dateTime))return c.json({error:'Select a future date within 180 days'},400);
  const db=await database(c),doc=await db.collection('doctors').findOne({_id:did,available:true});if(!doc)return c.json({error:'Doctor not available'},404);
  const patient=await db.collection('users').findOne({_id:new ObjectId(c.get('userId'))});if(!patient)return c.json({error:'Account not found'},404);
  const record={doctorId:did,patientId:patient._id,doctorName:doc.name,patientName:patient.name,dateTime:new Date(p.data.dateTime),reason:p.data.reason,status:'pending',createdAt:new Date()};
  const r=await db.collection('appointments').insertOne(record);return c.json({appointment:cleanAppointment({...record,_id:r.insertedId})},201);
});
app.get('/api/appointments/mine',auth,requireRole('patient'),async c=>{const records=await(await database(c)).collection('appointments').find({patientId:new ObjectId(c.get('userId'))}).sort({createdAt:-1}).limit(100).toArray();return c.json({appointments:records.map(cleanAppointment)})});
app.get('/api/appointments/doctor',auth,requireRole('doctor'),async c=>{
  const db=await database(c),doc=await db.collection('doctors').findOne({ownerId:new ObjectId(c.get('userId'))});if(!doc)return c.json({appointments:[]});
  const records=await db.collection('appointments').find({doctorId:doc._id}).sort({createdAt:-1}).limit(100).toArray();return c.json({appointments:records.map(cleanAppointment)});
});
app.put('/api/appointments/:id',auth,requireRole('patient'),async c=>{
  const id=oid(c.req.param('id'));if(!id)return c.json({error:'Invalid appointment ID'},400);
  const p=updateAppointmentSchema.safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  if(!future(p.data.dateTime))return c.json({error:'Select a future date within 180 days'},400);
  const a=await(await database(c)).collection('appointments').findOneAndUpdate({_id:id,patientId:new ObjectId(c.get('userId')),status:'pending'},{$set:{dateTime:new Date(p.data.dateTime),reason:p.data.reason,updatedAt:new Date()}},{returnDocument:'after'});
  return a?c.json({appointment:cleanAppointment(a)}):c.json({error:'Only your pending appointments can be edited'},404);
});
app.patch('/api/appointments/:id/status',auth,async c=>{
  const id=oid(c.req.param('id'));if(!id)return c.json({error:'Invalid appointment ID'},400);
  const p=z.object({status:z.enum(['confirmed','completed','cancelled'])}).safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  const db=await database(c),role=c.get('role');
  let filter:any={_id:id};
  if(role==='patient') {if(p.data.status!=='cancelled')return c.json({error:'Patients may only cancel appointments'},403);filter.patientId=new ObjectId(c.get('userId'));filter.status={$in:['pending','confirmed']};}
  else {const doc=await db.collection('doctors').findOne({ownerId:new ObjectId(c.get('userId'))});if(!doc)return c.json({error:'Create your doctor profile first'},404);filter.doctorId=doc._id;filter.status=p.data.status==='completed'?'confirmed':'pending';}
  const a=await db.collection('appointments').findOneAndUpdate(filter,{$set:{status:p.data.status,updatedAt:new Date()}},{returnDocument:'after'});
  return a?c.json({appointment:cleanAppointment(a)}):c.json({error:'Appointment not found or transition not allowed'},404);
});
app.delete('/api/appointments/:id',auth,requireRole('patient'),async c=>{
  const id=oid(c.req.param('id'));if(!id)return c.json({error:'Invalid appointment ID'},400);
  const r=await(await database(c)).collection('appointments').deleteOne({_id:id,patientId:new ObjectId(c.get('userId')),status:{$in:['pending','cancelled','completed']}});
  return r.deletedCount?c.json({message:'Appointment deleted'}):c.json({error:'Cannot delete this appointment'},404);
});

// Workers AI suggests a specialty only; this is never a diagnosis or medical triage.
app.post('/api/ai/specialty',auth,async c=>{
  const p=aiSchema.safeParse(await parseBody(c));if(!p.success)return c.json({error:issue(p.error)},400);
  if(!c.env.AI)return c.json({error:'Workers AI binding not configured'},503);
  const concern=p.data.concern.replace(/\b[\w.-]+@[\w.-]+\.\w+\b/g,'[redacted email]').replace(/\+?\d[\d\s-]{8,}\d/g,'[redacted phone]');
  const critical=/chest pain|can't breathe|cannot breathe|difficulty breathing|stroke|unconscious|severe bleeding|suicid|overdose|seizure|anaphylax|face droop/i.test(concern);
  if(critical)return c.json({specialty:'General Physician',explanation:'Some symptoms described may require immediate emergency assessment. Do not rely on this app. Contact local emergency services or go to an emergency department now.',emergency:true,disclaimer:'Educational guidance only; not a diagnosis, prescription, or emergency service.'});
  const allowed=specialties.join(', ');
  const result:any=await c.env.AI.run('@cf/meta/llama-3.1-8b-instruct',{messages:[{role:'system',content:`You are a clinic directory helper, NOT a doctor. Choose exactly one specialty from: ${allowed}. Never diagnose, prescribe, give treatment, promise availability, or suggest delay of urgent care. Reply in exactly two lines: SPECIALTY: <one listed specialty> and REASON: <one short, non-diagnostic explanation of the specialty's focus>. No other lines.`},{role:'user',content:`Which type of doctor might someone consult for this non-emergency concern? ${concern}`}]});
  const output=typeof result?.response==='string'?result.response:'';
  const match=output.match(/SPECIALTY:\s*([^\n\r]+)/i);const selected=specialties.find(s=>s.toLowerCase()===match?.[1]?.trim().toLowerCase());
  if(!selected)return c.json({error:'AI response could not be verified. Please search the doctor directory.'},502);
  const explanation=output.match(/REASON:\s*([^\n\r]+)/i)?.[1]?.trim().slice(0,220)||`A ${selected} may be a relevant specialist to consult.`;
  return c.json({specialty:selected,explanation,emergency:false,disclaimer:'AI guidance is not a medical diagnosis. For urgent or severe symptoms, seek immediate medical care.'});
});
app.onError((e,c)=>{console.error('DoctorConnect API error',e?.message||'unknown');return c.json({error:'Server error. Please try again.'},500)});
export default app;
