# StreamHub — YouTube-Style Video Platform

A full-stack, dark-themed YouTube-style video upload and streaming platform built with Python 3.12 and vanilla HTML/CSS/JS — ready for **GitHub + Vercel** deployment (with Cloudinary for permanent video storage) AND local execution.

## Deploy to Vercel via GitHub (Step-by-Step)
1. **Create a free Cloudinary account** at [cloudinary.com](https://cloudinary.com) (25 GB free).
   - From your Cloudinary Dashboard, copy:
     - `Cloud Name`
     - `API Key`
     - `API Secret`
2. **Push this folder to GitHub**:
   ```bash
   git init
   git add .
   git commit -m "Initial StreamHub Vercel build"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO>.git
   git push -u origin main
   ```
3. **Deploy on Vercel**:
   - Go to [vercel.com](https://vercel.com) → **Add New → Project** → Import your GitHub repo.
   - Under **Environment Variables**, add:
     - `CLOUDINARY_CLOUD_NAME`
     - `CLOUDINARY_API_KEY`
     - `CLOUDINARY_API_SECRET`
   - Click **Deploy**!

## Run Locally
```bash
python local_server.py
```
Open `http://localhost:3000` in your browser.
