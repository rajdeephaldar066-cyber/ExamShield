import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ExamShield — AI-Powered Cheat-Proof Exam Platform",
  description:
    "Upload documents to generate AI-parsed exams and share a separate locked-down student exam link.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
