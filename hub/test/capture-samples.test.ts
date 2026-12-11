import { describe, expect, it } from "vitest";
import { cleanScanned, parseCapture, type Draft } from "../src/capture/parse";

// Real messages families received, with names, numbers and links replaced (#46, #58).
// Each lists only the fields a person would check; the rest may be anything.
type Sample = {
  name: string;
  now: string;
  text: string;
  want: Omit<Partial<Draft>, "title" | "deadline"> & { title?: RegExp; deadline?: unknown };
};

const samples: Sample[] = [
  {
    name: "NHS hospital text",
    now: "2027-03-10T10:00:00Z",
    text: "From: BHRUT NHS\n\nDear Sam Rivers,\n\nPain Management appointment reminder: 23 Mar at 10:15 AM at St George's Health & Wellbeing Hub.\n\nView your appointment online: https://example.nhs.uk/a/123\n\nFor queries contact 01700 000 000",
    want: {
      date: "2027-03-23",
      start_time: "10:15",
      kind: "appointment",
      location: "St George's Health & Wellbeing Hub",
      title: /^Pain Management appointment/,
    },
  },
  {
    name: "hospital text with a short UK date",
    now: "2026-12-07T10:00:00Z",
    text: "This is a reminder that you have a gynaecology appointment at Gynaecology Dept Yellow Zone Croydon Hospital on 11/12/26 at 15:00. Reply REBOOK 0000 if you would like to reschedule this appointment or reply CANCEL 0000 if the appointment is no longer required and you would like to be discharged. Please respond within 3 days. You can see your appointment letter online. If you fail to attend your appointment you may be discharged back to your GP.",
    want: {
      date: "2026-12-11",
      start_time: "15:00",
      kind: "appointment",
      location: "Gynaecology Dept Yellow Zone Croydon Hospital",
      title: /^gynaecology appointment$/i,
    },
  },
  {
    name: "GP text with a US-style time",
    now: "2026-11-25T10:00:00Z",
    text: "(Park Family Practice) Alex, this is a reminder that you have an appointment with Dr. Von on Dec. 1 at 11 a.m. Please reply C to confirm or R to reschedule.",
    want: {
      date: "2026-12-01",
      start_time: "11:00",
      kind: "appointment",
      title: /^appointment with Dr\.? Von$/i,
      person_names: ["Alex"],
    },
  },
  {
    name: "GP text with a written-out date",
    now: "2017-10-20T10:00:00Z",
    text: 'You have an appointment with Dr Wallace GP at 03:10 PM on 26-Oct-2017 at 1 High St., Manly. You can reply "Yes" to this message to confirm, or "No" to cancel. If you need reschedule, please call us at 0000 0000.',
    want: {
      date: "2017-10-26",
      start_time: "15:10",
      kind: "appointment",
      title: /^appointment with Dr Wallace GP$/i,
    },
  },
  {
    name: "school email with a reply deadline and an event",
    now: "2026-11-25T10:00:00Z",
    text: "Dear Parents and Carers,\n\nPlease find attached letters about Christmas events and Nativity and Christmas performances.\n\nPlease use the Teachers2Parents form, that will be emailed to you shortly, to specify which date (from the list of dates below) you would like to attend - for your child's year group. You may request for two adults to visit either one of the dates below or you may request for one adult to attend each performance.\n\nPlease be aware that requests can only be made up until Wednesday 2nd December in order for us to plan seating. You will not be given a ticket for this event.\n\nDonations to Save the Children can be made via ParentPay for Christmas Jumper Day which will take place on Thursday 10th December.\n\nKind regards,",
    want: {
      date: "2026-12-10",
      all_day: true,
      kind: "school",
      title: /^Christmas Jumper Day$/,
      deadline: { date: "2026-12-02", title: expect.stringMatching(/request/i) },
    },
  },
  {
    name: "school form to fill in, no date",
    now: "2026-12-07T10:00:00Z",
    text: "Hillside Infant School via Messenger Forms\n\nYou have been sent a form to complete Science Club After School Activity - Spring 1, 2027.\nThis form is regarding Maya\nhttps://forms.example/T/?k=abc",
    want: {
      date: null,
      kind: "school",
      title: /Science Club After School Activity/,
      person_names: ["Maya"],
    },
  },
  {
    name: "online parent course",
    now: "2026-12-07T10:00:00Z",
    text: "Dear Parents/ Carers,\n\nPlease find attached flyer for an upcoming virtual training course for parents and carers on Supporting Communication and Social Relationships at Home - Practical Strategies from Nursery to Secondary which will take place on 17th of December at 1pm via Zoom (delivered by Allen Speech Therapy.)\n\nPlease also find attached a flyer with information on workshops and drop-in support for parents/carers of pupils with SEND.",
    want: {
      date: "2026-12-17",
      start_time: "13:00",
      location: "Zoom",
      title: /^Supporting Communication and Social Relationships at Home/,
    },
  },
];

// What the photo reader (tesseract.js) gave for screenshots of the same kinds of
// message, slips and all, with names, numbers and links replaced.
const scanned: Sample[] = [
  {
    name: "photo: hospital text screenshot with the phone's clock",
    now: "2027-03-10T10:00:00Z",
    text: "15:58 “ T=\n+44 7000 000000\n\nFrom: BHRUT NHS\nDear Sam Rivers,\nPain Management appointment\nreminder: 23 Mar at 10:15 AM at\nSt George's Health & Wellbeing\nHub.\nView your appointment online:\nhttps://example.nhs.uk/a/1\nFor queries contact 01700 000 000",
    want: {
      date: "2027-03-23",
      start_time: "10:15",
      kind: "appointment",
      location: "St George's Health & Wellbeing Hub",
      title: /^Pain Management appointment$/,
    },
  },
  {
    name: "photo: GP text wrapped mid-date",
    now: "2017-10-20T10:00:00Z",
    text: 'You have an appointment with Dr\nWallace GP at 03:10 PM on 26-\n0ct-2017 at 1 High St.,\nManly, 2095 NSW, Australia. You\ncan reply "Yes" to this message to\nconfirm, or "No" to cancel. If you\nneed reschedule, please call us at\n(02) #000 0000.',
    want: {
      date: "2017-10-26",
      start_time: "15:10",
      kind: "appointment",
      title: /^Appointment with Dr Wallace GP$/,
    },
  },
  {
    name: "photo: GP text with run-together words",
    now: "2026-11-25T10:00:00Z",
    text: "(Park Family Practice) Alex,\nthis is a reminder that you\nhave an appointment with\nDr. Von on Dec. 1at 11a.m.\nPlease reply C to confirm or\nRto reschedule.",
    want: {
      date: "2026-12-01",
      start_time: "11:00",
      kind: "appointment",
      title: /^Appointment with Dr\. Von$/,
      person_names: ["Alex"],
    },
  },
  {
    name: "photo: school email with a misread month",
    now: "2026-11-25T10:00:00Z",
    text: 'Dear Parents and Carers,\n\nPlease find attached letters about Christmas events\nand Nativity and Christmas performances.\n\nPlease be aware that requests can only be made up\nuntil Wednesday 2"d pecember in order for us to plan\nseating. You will not be given a ticket for this event.\nDonations to Save the Children can be made via\nParentPay for Christmas Jumper Day which will take\nplace on Thursday 10th December.\n\nKind regards,',
    want: {
      date: "2026-12-10",
      kind: "school",
      title: /^Christmas Jumper Day$/,
      deadline: { title: "Send request", date: "2026-12-02" },
    },
  },
  {
    name: "photo: school form with a letterhead",
    now: "2026-12-07T10:00:00Z",
    text: "& Hillside Infant School\nvia Messenger Forms\n\nYou have been sent a form to complete Science\nClub After School Activity -Spring 1, 2027.\nThis form is regarding Maya\nhttps://forms.example/T/?\npopup=abc&k=xyz",
    want: {
      date: null,
      title: /^Form: Science Club After School Activity/,
      person_names: ["Maya"],
    },
  },
  {
    name: "photo: online parent course",
    now: "2026-12-07T10:00:00Z",
    text: "Dear Parents/ Carers,\n\nPlease find attached flyer for an upcoming\nvirtual training course for parents and carers on\nSupporting Communication and Social\nRelationships at Home - Practical Strategies\nfrom Nursery to Secondary which will take\nplace on 17th of December at 1pm via Zoom\n(delivered by Allen Speech Therapy.)\n\nPlease also find attached a flyer with\ninformation on workshops and drop-in support |\nfor parents/carers of pupils with SEND.",
    want: {
      date: "2026-12-17",
      start_time: "13:00",
      location: "Zoom",
      title: /^Supporting Communication and Social Relationships at Home$/,
    },
  },
];

const people = ["Alex", "Sam", "Maya", "Leo"];

describe("real samples read from photos", () => {
  for (const s of scanned) {
    it(s.name, () => {
      const d = parseCapture(cleanScanned(s.text), { now: new Date(s.now), people });
      const { title, ...rest } = s.want;
      expect(d).toMatchObject(rest);
      if (title) expect(d.title).toMatch(title);
    });
  }
});

describe("real samples", () => {
  for (const s of samples) {
    it(s.name, () => {
      const d = parseCapture(s.text, { now: new Date(s.now), people });
      const { title, ...rest } = s.want;
      expect(d).toMatchObject(rest);
      if (title) expect(d.title).toMatch(title);
    });
  }
});
