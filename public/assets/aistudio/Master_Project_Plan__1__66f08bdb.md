# 📝 Master Project Plan: Cloudflare Edge Live Support

## 1. Project Overview (ภาพรวมโครงการ)
พัฒนาระบบ Live Support Chat (ระบบแชทซัพพอร์ตลูกค้า) ที่สามารถนำสคริปต์ไปฝัง (Embed) ไว้ที่มุมขวาล่างของเว็บไซต์ใดก็ได้ ทำงานแบบ Real-time โดยโฮสต์บนระบบนิเวศของ Cloudflare 100% และมีการบริหารจัดการโควต้าอย่างเคร่งครัดให้อยู่ภายใต้แพ็กเกจ Workers Paid ($5/เดือน)

## 2. Core Features (ฟีเจอร์หลักที่ต้องการ)
**ฝั่งลูกค้า (Customer Widget):**
*   **Embed Code:** ก๊อปปี้สคริปต์ `<script src=".../widget.js"></script>` ไปวางหน้าเว็บแล้วทำงานได้ทันที
*   **Pre-chat Form:** ก่อนเริ่มแชท ลูกค้าต้องกรอก ชื่อ, เบอร์โทรศัพท์ และ เลือกหมวดหมู่ (เช่น สอบถามทั่วไป, ปัญหาการชำระเงิน)
*   **Routing & Queue:** เมื่อเลือกหมวดหมู่ ระบบจะจับคู่กับแอดมินที่ดูแลหมวดหมู่นั้น หากแอดมินติดสาย ระบบจะมีคิว (Queue System) แจ้งให้ลูกค้ารอ
*   **Real-time Chat:** ส่งข้อความและรูปภาพโต้ตอบได้ทันที

**ฝั่งผู้ดูแลระบบ (Admin Dashboard):**
*   **Web-based Admin:** แอดมินทำงานผ่านหน้าเว็บเบราว์เซอร์ 100% (เข้าผ่านโดเมนที่ผูกกับ Cloudflare Pages)
*   **Chat Management:** กดรับสายลูกค้า, ดูประวัติการแชท, ส่งข้อความและรูปภาพ
*   **Chat Handoff (โอนสาย):** หากตอบไม่ได้ หรือผิดหมวด แอดมินสามารถกดส่งต่อ (Transfer) ห้องแชทนั้นไปให้แอดมินคนอื่นหรือหมวดหมู่อื่นได้
*   **Security:** ล็อกอินเข้าสู่ระบบหลังบ้านผ่าน Cloudflare Zero Trust (ส่ง OTP เข้าอีเมล)

## 3. Technology Stack (เทคโนโลยีที่ใช้)
โปรเจคจะถูกจัดเป็น **pnpm workspace (Monorepo)** เพื่อให้แชร์โครงสร้างข้อมูล (Types) ร่วมกันได้ โดยใช้ชุด Tech Stack เวอร์ชันล่าสุดที่รีดประสิทธิภาพให้เบาที่สุด โหลดไว ดังนี้:

| ส่วนประกอบ (Layer) | เทคโนโลยี & เวอร์ชันล่าสุด | บทบาทและเหตุผลที่เลือกใช้ |
| :--- | :--- | :--- |
| **1. Customer Widget**<br>(สคริปต์ฝังหน้าเว็บลูกค้า) | **Preact 11 (11.2)** + **Tailwind CSS v4.3** + **Vite 8.4** (Library Mode) | เขียนด้วย Syntax เหมือน React ทุกอย่าง แต่ไฟล์เล็กเพียง ~4KB ใช้ Vite มัดรวม CSS + JS เป็นไฟล์ `widget.js` ไฟล์เดียว พร้อมครอบด้วย Shadow DOM เพื่อไม่ให้สไตล์ตีกับเว็บลูกค้า |
| **2. Admin Dashboard**<br>(เว็บหลังบ้านแอดมิน) | **React 19.3** + **React Compiler 1.0** + **shadcn/ui v4** + **Tailwind CSS v4.3** | ทำงานบน Cloudflare Pages (`pages.dev`) แบนด์วิดท์ไม่จำกัด มี React Compiler ช่วยทำ Auto-memoization ลดการ Re-render เวลาข้อความแชทเด้งรัวๆ |
| **3. Real-time & API**<br>(ระบบคิว, แชท, โอนสาย) | **TypeScript** + **Hono v5** + **Cloudflare Workers & Durable Objects** | Hono v5 เป็น ESM-only ที่เบาและเร็วมากบน Edge ส่วน Durable Objects ใช้ WebSocket Hibernation API คุมห้องแชทและคิวแบบ Real-time |
| **4. Database, Storage & Auth** | **Cloudflare D1** + **Drizzle ORM** + **Cloudflare R2** + **Zero Trust Access** | Drizzle เป็น Type-safe ORM ที่ไม่มี Overhead เก็บรูปบน R2 (ฟรีค่าดึงข้อมูลออก) และใช้ Zero Trust ล็อกอินแอดมินด้วย OTP ผ่านอีเมลโดยไม่ต้องเขียนระบบ Auth เอง |

## 4. Quota Optimization Strategy (กลยุทธ์ประหยัดโควต้า Cloudflare)
จุดเด่นที่ทำให้สแต็กชุดนี้ "เร็ว ลื่น เบา" และคุมให้อยู่ในโควต้า Workers Paid ($5/เดือน) ได้แบบสบายๆ:

*   **Widget เบาหวิวระดับไม่กี่สิบ KB:** การใช้ Preact 11 คู่กับ Tailwind CSS v4.3 (ที่เป็น CSS-first engine ไม่มี JavaScript runtime) ทำให้โค้ดที่ลูกค้าก๊อปไปแปะหน้าเว็บโหลดเสร็จในเสี้ยววินาที ไม่หน่วงคะแนน PageSpeed ของเว็บปลายทาง
*   **WebSocket จำศีลอัตโนมัติ (Zero Idle Cost):** Durable Objects เวอร์ชันปัจจุบันรองรับ Hibernation API เมื่อลูกค้าเปิดหน้าแชทค้างไว้แต่ไม่ได้พิมพ์อะไรเกิน 10 วินาที ระบบจะตัดเข้าโหมดจำศีลทันที (ไม่คิดเงินค่า Compute Duration) และตื่นขึ้นมาใหม่เฉพาะเสี้ยววินาทีที่มีข้อความส่งเข้า-ออก
*   **ลดการเขียน Database ลง 95%:** ระหว่างคุยกัน ข้อความทั้งหมดจะวิ่งอยู่ใน Memory ของ Durable Objects และจะถูกเขียนลง D1 แบบ Batch Write (มัดรวมก้อนเดียว) เฉพาะตอนจบแชทหรือโอนสาย ทำให้โควต้า Write 50 ล้านครั้ง/เดือน แทบไม่กระดิก
*   **อัปโหลดรูปตรงเข้า R2 (Direct Upload):** ฝั่ง Widget และ Admin จะขอ Pre-signed URL จาก Hono แล้วโยนไฟล์รูปตรงเข้า R2 ทันที โดยไม่ผ่าน Worker ช่วยประหยัด RAM และ CPU ของ Worker ได้เต็มที่

## 5. Development Phases (แผนการพัฒนา 4 ระยะ)
*   **Phase 1: Foundation & Database**
    *   ตั้งค่า Monorepo
    *   สร้าง WebSocket Types/Events (Shared)
    *   ออกแบบตารางฐานข้อมูล D1 ด้วย Drizzle ORM (Users, Rooms, Categories, Messages)
*   **Phase 2: Real-time Backend (Worker & Durable Objects)**
    *   เขียน Hono API สำหรับเชื่อมต่อและจัดการห้องแชท
    *   สร้าง Durable Objects สำหรับ `ChatRoom` (จัดการข้อความ/จำศีล) และ `QueueManager` (จัดการคิวและโอนสาย)
*   **Phase 3: Customer Widget (UI)**
    *   สร้าง UI หน้าต่างแชทมุมขวาล่าง
    *   เชื่อมต่อ WebSocket และทำระบบกรอกฟอร์ม
    *   ตั้งค่า Vite ให้ Build เป็น Standalone Script
*   **Phase 4: Admin Dashboard (UI)**
    *   สร้างหน้าจอควบคุมสำหรับแอดมิน
    *   ทำระบบ List คิว, หน้าต่างแชทหลัก และปุ่มโอนสาย