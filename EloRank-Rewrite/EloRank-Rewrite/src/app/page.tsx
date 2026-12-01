"use client";
import { useEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { mount } from "../lib/client";
export default function Arena() {
  const root = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (root.current) return mount(root.current);
  }, []);
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
    >
      <div ref={root} aria-label="EloRank">
        <p>Opening the football index…</p>
      </div>
    </motion.div>
  );
}
