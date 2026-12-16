import React from 'react'
import {createRoot} from 'react-dom/client'
import '../action.js'

function Initials() {
  return <><h1>Initials</h1><form><label>Full name <input name="text" required /></label>
    <button>Make initials</button> <output aria-live="polite" /></form></>
}
createRoot(document.getElementById('root')).render(<Initials />)
