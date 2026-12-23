(async function exportWhatsAppContactsWithNumbers() {
    console.log("🔍 Accessing WhatsApp Web internal database (IndexedDB)...");
    const contactsMap = new Map();

    // Helper to clean and store valid phone numbers
    function addContact(rawPhone, name, isSavedContact = true) {
        if (!rawPhone) return;
        // Strip out @c.us,device IDs (:12), and non-digits
        let phone = String(rawPhone).split('@')[0].split(':')[0].replace(/\D/g, '');
        
        // Valid phone numbers are typically 10 to 15 digits
        if (phone.length >= 10 && phone.length <= 15) {
            const cleanName = (name || "").trim();
            const existing = contactsMap.get(phone);
            
            // Update if new, or if we found a proper saved name instead of "Unknown"
            if (!existing || (!existing.name || existing.name === "Unknown" || existing.name === phone) && cleanName) {
                contactsMap.set(phone, {
                    name: cleanName || "Unsaved Contact",
                    phone: phone,
                    saved: isSavedContact ? "Yes" : "No"
                });
            }
        }
    }

    // METHOD 1: Read directly from WhatsApp's IndexedDB ('model-storage')
    try {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open("model-storage");
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });

        const storeNames = Array.from(db.objectStoreNames);
        console.log("📂 Found database tables:", storeNames);

        // 1A. Extract from 'contact' table (Has all your saved address book contacts)
        if (storeNames.includes("contact")) {
            const contacts = await new Promise((resolve, reject) => {
                const tx = db.transaction("contact", "readonly");
                const req = tx.objectStore("contact").getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });

            contacts.forEach(c => {
                const id = c.id || "";
                // Only grab individual users (@c.us), ignore groups (@g.us) and broadcasts
                if (typeof id === "string" && id.endsWith("@c.us")) {
                    const name = c.name || c.shortName || c.pushname || c.verifiedName || "";
                    const isSaved = Boolean(c.name || c.isAddressBookContact);
                    // Include if they have a name or are in your address book
                    if (isSaved || name) {
                        addContact(id, name, isSaved);
                    }
                } else if (c.phoneNumber) {
                    // Handle newer WhatsApp LID (Linked ID) privacy format if present
                    const name = c.name || c.shortName || c.pushname || "";
                    addContact(c.phoneNumber, name, Boolean(c.name));
                }
            });
            console.log(`✅ Extracted ${contactsMap.size} contacts from the 'contact' table.`);
        }

        // 1B. Extract from 'chat' table (Catches active chats even if not saved in address book)
        if (storeNames.includes("chat")) {
            const chats = await new Promise((resolve, reject) => {
                const tx = db.transaction("chat", "readonly");
                const req = tx.objectStore("chat").getAll();
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });

            chats.forEach(chat => {
                const id = chat.id || "";
                if (typeof id === "string" && id.endsWith("@c.us")) {
                    const name = chat.name || chat.formattedTitle || "";
                    addContact(id, name, Boolean(chat.name));
                }
            });
            console.log(`✅ Total unique numbers after scanning 'chat' table: ${contactsMap.size}`);
        }
        
        db.close();
    } catch (err) {
        console.warn("⚠️ IndexedDB read blocked or failed, switching to React Fiber DOM scanner...", err);
    }

    // METHOD 2: Fallback / Supplement via React Fiber on the Chat List (Auto-Scrolls for 10s pause)
    if (contactsMap.size < 30) {
        console.log("⏳ Scanning chat list via React Fiber & auto-scrolling (10s stop timer)...");
        const chatContainer = document.querySelector('div[aria-label="Chat list"]') || document.querySelector('#pane-side');
        
        function scanReactDOM() {
            const rows = document.querySelectorAll('div[role="listitem"], div[data-testid="cell-frame-container"]');
            rows.forEach(row => {
                const fiberKey = Object.keys(row).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                if (!fiberKey) return;
                
                let curr = row[fiberKey];
                let depth = 0;
                while (curr && depth < 25) {
                    const props = curr.memoizedProps;
                    if (props) {
                        const chatObj = props.chat || props.contact || props.data || (props.item && props.item.chat);
                        if (chatObj && chatObj.id) {
                            const rawId = typeof chatObj.id === 'object' ? (chatObj.id._serialized || chatObj.id.user) : String(chatObj.id);
                            if (rawId && rawId.includes('@c.us')) {
                                const name = chatObj.name || chatObj.formattedTitle || chatObj.pushname || "";
                                addContact(rawId, name, true);
                                break;
                            }
                        }
                    }
                    curr = curr.return;
                    depth++;
                }
            });
        }

        if (chatContainer) {
            let lastScroll = -1;
            let pauseSeconds = 0;
            await new Promise(resolve => {
                const timer = setInterval(() => {
                    scanReactDOM();
                    chatContainer.scrollTop += 600;
                    if (chatContainer.scrollTop === lastScroll) {
                        pauseSeconds++;
                        console.log(`⏸️ End of scroll check: ${pauseSeconds}/10s (Captured: ${contactsMap.size})`);
                        if (pauseSeconds >= 10) {
                            clearInterval(timer);
                            resolve();
                        }
                    } else {
                        pauseSeconds = 0;
                        lastScroll = chatContainer.scrollTop;
                        console.log(`🔄 Scrolling... Captured ${contactsMap.size} numbers so far.`);
                    }
                }, 1000);
            });
        } else {
            scanReactDOM();
        }
    }

    // 3. Export results to CSV
    const results = Array.from(contactsMap.values());
    if (results.length === 0) {
        console.error("❌ No phone numbers could be extracted. Make sure WhatsApp Web is fully loaded.");
        return;
    }

    console.log(`🎉 Success! Exporting ${results.length} contacts with phone numbers to CSV...`);

    let csv = "\uFEFFName,Phone,Saved_In_Contacts\n"; // \uFEFF ensures Hindi/emoji names open cleanly in Excel
    results.forEach(r => {
        const safeName = `"${String(r.name).replace(/"/g, '""')}"`;
        const safePhone = `"${String(r.phone)}"`;
        csv += `${safeName},${safePhone},${r.saved}\n`;
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `whatsapp_contacts_${results.length}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
})();