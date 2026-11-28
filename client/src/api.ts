import axios from 'axios';

export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:8787').replace(/\/$/, '');
export const api = axios.create({baseURL:API_URL,timeout:45000});
api.interceptors.request.use(config=>{const token=localStorage.getItem('doctorconnect_token');if(token)config.headers.Authorization=`Bearer ${token}`;return config;});
export const messageOf=(error:unknown)=>axios.isAxiosError(error)?(error.response?.data?.error || error.message):'Something went wrong. Please try again.';

export const SPECIALTIES=['General Physician','Cardiologist','Dermatologist','Dentist','Pediatrician','Orthopedic','Neurologist','ENT Specialist','Gynecologist','Psychiatrist','Ophthalmologist'] as const;
export type Specialty=typeof SPECIALTIES[number];
export type Role='patient'|'doctor';
export type User={id:string;name:string;email:string;role:Role};
export type Doctor={id:string;ownerId:string;name:string;specialty:Specialty;city:string;hospital:string;experienceYears:number;fee:number;bio:string;available:boolean;verified:boolean};
export type DoctorForm={specialty:Specialty;city:string;hospital:string;experienceYears:number;fee:number;bio:string;available:boolean};
export type Appointment={id:string;doctorId:string;patientId:string;doctorName:string;patientName:string;dateTime:string;reason:string;status:'pending'|'confirmed'|'completed'|'cancelled';createdAt:string};
